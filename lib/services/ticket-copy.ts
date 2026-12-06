// Shared steps for split and clone: both start a new ticket from an
// existing one. Kept in one place so a split ticket and a cloned ticket are
// created, announced and followed up the same way.

import "server-only";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db/client";
import { jobs, messages, tickets, users, workflows } from "@/lib/db/schema";
import { TICKET_ORIGINS, TICKET_PRIORITIES, TICKET_STATUSES } from "@/lib/db/schema/enums";
import { normalizeAddress } from "@/lib/email/headers";
import { replyMessageId } from "@/lib/email/message-id";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { formatFieldValue, type FieldDefForSchema } from "@/lib/fields/schema";
import { renderTemplate } from "@/lib/workflows/template";
import { addCollaboratorsInTx } from "./collaborators";
import { NO_REPLY_SENDERS } from "@/lib/email/auto-reply";
import { getSupportSender, isOwnAddress, queueEmailSend, type Tx } from "./messages";
import { queueAgentNotification } from "./notifications";
import { startingTeamId, userCanSeeTicket } from "./ticket-teams";

/** A custom field the original has a value for, as people read it (option labels, "Yes"/"No"). */
export type CustomValue = { key: string; label: string; value: string };

/** The original's filled-in custom fields, in display order, for the split and clone dialogs. */
export function customValues(defs: Pick<FieldDefForSchema, "key" | "label" | "type" | "options">[], custom: Record<string, unknown>): CustomValue[] {
  return defs
    .map((d) => ({ key: d.key, label: d.label, value: formatFieldValue(d, custom[d.key]) }))
    .filter((field) => field.value !== "");
}

/** Find the requester's user row by email, creating one (no credentials) if new. */
export async function findOrCreateRequester(tx: Tx, email: string): Promise<{ id: string; email: string; name: string }> {
  const address = normalizeAddress(email);
  await tx.insert(users).values({ email: address, name: address.split("@")[0], role: "requester" }).onConflictDoNothing({ target: users.email });
  const [user] = await tx.select({ id: users.id, email: users.email, name: users.name }).from(users).where(eq(users.email, address));
  return user;
}

export type NewTicketValues = {
  subject: string;
  requesterId: string;
  channel: (typeof tickets.$inferInsert)["channel"];
  status: (typeof TICKET_STATUSES)[number];
  priority: (typeof TICKET_PRIORITIES)[number];
  category: string | null;
  tags: string[];
  teamId: string | null;
  assigneeId: string | null;
  custom: Record<string, unknown>;
  confidential: boolean;
  createdVia: Extract<(typeof TICKET_ORIGINS)[number], "split" | "clone">;
};

/**
 * Insert the new ticket and its `created` event (meta.via, fromTicketNumber).
 * Like tickets.create: an agent who couldn't otherwise see the new ticket
 * (no team, or a confidential copy) is added to it, and a new assignee
 * other than the actor is told. The caller adds messages, then syncSla.
 */
export async function insertNewTicket(
  tx: Tx,
  actor: Actor,
  values: NewTicketValues,
  created: { fromTicketNumber: number } & Record<string, unknown>,
): Promise<{ id: string; number: number }> {
  const teamId = values.teamId ?? (await startingTeamId(tx, actor.type === "user" ? actor.id : null));
  const [ticket] = await tx
    .insert(tickets)
    .values({ ...values, teamId })
    .returning({ id: tickets.id, number: tickets.number });
  await writeTicketEvent(tx, actor, { ticketId: ticket.id, type: "created", meta: { ...created, via: values.createdVia } });

  if (
    actor.type === "user" &&
    actor.id &&
    actor.role &&
    !(await userCanSeeTicket(tx, { id: actor.id, role: actor.role }, { id: ticket.id, teamId, assigneeId: values.assigneeId, confidential: values.confidential }))
  ) {
    await addCollaboratorsInTx(tx, actor, ticket, [actor.id]);
  }
  if (values.assigneeId && values.assigneeId !== actor.id) {
    await queueAgentNotification(tx, {
      userId: values.assigneeId,
      ticketId: ticket.id,
      ticketNumber: ticket.number,
      type: "assigned",
      idempotencyKey: `assigned:${ticket.id}:${values.assigneeId}:created`,
    });
  }
  return ticket;
}

/**
 * Email the requester from the new ticket (the split notice, the clone
 * acknowledgement). Stored as a public outbound message and queued as an
 * `email.send` job, so it goes out after commit and is retried by the sweep.
 * It never counts as a first response. Never sent to no-reply or our own
 * addresses. Returns why it wasn't sent, if it wasn't.
 */
export async function queueRequesterEmail(
  tx: Tx,
  actor: Actor,
  input: {
    ticket: { id: string; number: number };
    channel: NewTicketValues["channel"];
    requester: { email: string; name: string };
    text: string;
    kind: "split_notice" | "clone_ack";
    /**
     * Thread the email under this Message-ID and send it only to the
     * requester (a "directed notice", see deliverOutboundMessage). For an
     * excerpt: the new ticket has no email of its own to reply to yet.
     */
    inReplyTo?: string | null;
  },
): Promise<{ sent: true; messageId: string } | { sent: false; reason: string }> {
  const support = await getSupportSender(tx);
  // Loop protection: never to a no-reply robot or to ourselves. No hourly
  // cap: an agent asked for this one email, unlike a workflow's reply, and
  // the cap is often already used up by that ticket's own acknowledgement.
  const address = normalizeAddress(input.requester.email);
  if (NO_REPLY_SENDERS.test(address)) return { sent: false, reason: "the requester's address doesn't take replies" };
  if (isOwnAddress(support, address)) return { sent: false, reason: "the requester is our own support address" };
  const [message] = await tx
    .insert(messages)
    .values({
      ticketId: input.ticket.id,
      channel: input.channel,
      direction: "out",
      visibility: "public",
      // Written for the agent from a template: shown as Unseat, like the
      // workflow acknowledgement.
      authorType: "system",
      fromAddress: support.address,
      to: [{ address: input.requester.email, name: input.requester.name }],
      bodyText: input.text,
      emailMessageId: replyMessageId(input.ticket.number, support.domain),
      inReplyTo: input.inReplyTo ?? null,
    })
    .returning({ id: messages.id });
  await queueEmailSend(tx, { messageId: message.id, ticketId: input.ticket.id });
  await writeTicketEvent(tx, actor, {
    ticketId: input.ticket.id,
    type: "message_added",
    meta: { via: actor.type, messageId: message.id, direction: "out", visibility: "public", authorType: "system", [input.kind]: true },
  });
  return { sent: true, messageId: message.id };
}

/** Fill {{ticket.number}}, {{requester.name}} and the like in a notice. */
export async function renderNotice(
  tx: Tx,
  text: string,
  ticket: { number: number; subject: string; status: string; priority: string; category: string | null },
  requester: { email: string; name: string },
): Promise<string> {
  const support = await getSupportSender(tx);
  return renderTemplate(text, { ticket, requester, helpdesk: { name: support.name }, custom: {} });
}

/** The default "Acknowledge new requests" workflow (migration 0010). */
const ACK_WORKFLOW_ID = "00000000-0000-4000-8000-00000000b001";
const DEFAULT_ACK =
  "Thanks for contacting {{helpdesk.name}}. We received your request and opened ticket #{{ticket.number}}.\n\nReply to this email to add more details. Please keep the ticket number in the subject.";

/**
 * The acknowledgement text: the admin's wording from the "Acknowledge new
 * requests" rule if it's still there, else the wording it shipped with.
 */
export async function acknowledgementTemplate(tx: Tx): Promise<string> {
  const [rule] = await tx.select({ actions: workflows.actions }).from(workflows).where(eq(workflows.id, ACK_WORKFLOW_ID));
  const actions = Array.isArray(rule?.actions) ? (rule.actions as { type?: string; body?: unknown }[]) : [];
  const body = actions.find((a) => a.type === "send_reply_template")?.body;
  return typeof body === "string" && body.trim() ? body : DEFAULT_ACK;
}

// ---------------------------------------------------------------------------
// After commit: the AI pipeline on the new ticket
// ---------------------------------------------------------------------------

export const TICKET_COPY_FOLLOWUP_JOB = "tickets.copy_followup";

const FollowupPayload = z.object({
  ticketId: z.string().uuid(),
  /**
   * "new": a split or cloned ticket gets the AI pipeline (triage fills empty
   * fields, a summary). "summary": the split original's summary is redone.
   */
  mode: z.enum(["new", "summary"]),
  /** Unique per split or clone, so a retried job never runs a workflow twice. */
  eventKey: z.string().min(1),
});

/** Queue the follow-up inside the split/clone transaction. */
export async function queueCopyFollowup(tx: Tx, payload: z.infer<typeof FollowupPayload>): Promise<void> {
  await tx
    .insert(jobs)
    .values({ type: TICKET_COPY_FOLLOWUP_JOB, payload, idempotencyKey: `${TICKET_COPY_FOLLOWUP_JOB}:${payload.eventKey}:${payload.ticketId}` })
    .onConflictDoNothing({ target: jobs.idempotencyKey });
}

/**
 * Job handler. Split and clone tickets don't run "a ticket is created"
 * workflows, like other tickets an agent opens (D128), so the default
 * acknowledgement rule never emails the requester next to the split notice.
 * This differs from the split, merge and clone spec (6.4 step 7), on
 * purpose. The AI pipeline runs as for email; on a new ticket, field.changed
 * workflows then run for whatever it filled in, one level deep (the same
 * loop guard as processTicket). The split original only gets a fresh
 * summary: a split fires no workflows on the ticket it came from.
 */
export async function runCopyFollowupJob(payload: unknown): Promise<"done" | "busy"> {
  const { ticketId, mode, eventKey } = FollowupPayload.parse(payload);
  const db = getDb();
  const [latest] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(eq(messages.ticketId, ticketId))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  // A clone without its description has nothing for the AI to read.
  if (!latest) return "done";
  const { runAiPipeline } = await import("@/lib/ai/pipeline");
  const { databaseNow } = await import("./ai");
  const since = await databaseNow();
  const ai = await runAiPipeline({ ticketId, messageId: latest.id, trigger: mode === "new" ? "ticket.created" : "reply.received" });
  if (ai.status === "busy") return "busy";
  if (mode === "new" && ai.changedFields.length > 0) {
    const { runWorkflows } = await import("@/lib/workflows/engine");
    await runWorkflows({ ticketId, trigger: "field.changed", depth: 1, eventKey: `${eventKey}:ai`, since });
  }
  return "done";
}
