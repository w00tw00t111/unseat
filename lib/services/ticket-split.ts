// Split: move messages (or copy an excerpt) out of a ticket into a new one,
// when a requester raises a second, unrelated issue on an existing thread.
//
// Two modes:
//   - "messages": the chosen message rows MOVE to the new ticket, with their
//     files. Their Message-IDs move too, so a requester replying to one of
//     those emails lands on the new ticket; replies to the emails left
//     behind stay on the original. Any message may move (inbound or
//     outbound, public or internal) except the ticket's first one.
//   - "excerpt": text chosen inside one message becomes the new ticket's
//     first message, as a COPY; the original message is untouched. Rule 9:
//     the text must be a piece of the stored message (the requester's own
//     words), never something rewritten.
//
// One transaction: the new ticket, the moves, a split_from link, a `split`
// event and a note on the original, and the optional requester notice
// (queued as an email.send job). Rule 6 holds on both tickets.

import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { assertTicketVisible } from "@/lib/auth/ticket-access";
import { getDb } from "@/lib/db/client";
import { actions, attachments, jobs, messages, teams, ticketEvents, tickets, users } from "@/lib/db/schema";
import { MAX_FILES_PER_MESSAGE } from "@/lib/attachments/rules";
import { htmlToText } from "@/lib/email/sanitize";
import { normalizeAddress } from "@/lib/email/headers";
import { Conflict, Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { copiedCustom, defaultSplitSubject, isExcerptOf } from "@/lib/tickets/copy-fields";
import { customValues, type CustomValue } from "./ticket-copy";
import { planCopies, runCopiesNow, type PlannedCopy } from "./attachment-copy";
import { EMAIL_SEND_JOB, type Tx } from "./messages";
import { syncSla } from "./sla-engine";
import { addLinkInTx } from "./ticket-links";
import { activeTicketFields } from "./tickets";
import { findOrCreateRequester, insertNewTicket, queueCopyFollowup, queueRequesterEmail, renderNotice } from "./ticket-copy";
import { parseInput } from "./shared";

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

/** Which of the original's details the new ticket copies. Everything, unless unticked. */
export const SplitFieldsInput = z.object({
  team: z.boolean().default(true),
  category: z.boolean().default(true),
  tags: z.boolean().default(true),
  priority: z.boolean().default(true),
  assignee: z.boolean().default(true),
  /** Custom field keys to copy; left out copies all of them. Dependent dropdowns copy as whole chains. */
  custom: z.array(z.string()).optional(),
});

export const SplitTicketInput = z.object({
  /** The original ticket. */
  number: z.number().int().positive(),
  mode: z.enum(["messages", "excerpt"]),
  /** Messages mode: the messages to move. */
  messageIds: z.array(z.string().uuid()).max(500).optional(),
  /** Messages mode: also move every later message from the same sender(s). */
  includeLaterFromSender: z.boolean().default(false),
  /** Excerpt mode: the message and the text chosen in it. */
  excerpt: z.object({ messageId: z.string().uuid(), text: z.string().trim().min(1).max(50_000) }).optional(),
  /** Excerpt mode: files of that message to copy to the new ticket. */
  copyAttachmentIds: z.array(z.string().uuid()).max(MAX_FILES_PER_MESSAGE).optional(),
  subject: z.string().trim().min(1, "Give the new ticket a subject").max(500),
  /** Defaults to the author of the first moved inbound message (or the excerpt's), else the original's requester. */
  requesterEmail: z.string().trim().email().optional(),
  fields: SplitFieldsInput.default({ team: true, category: true, tags: true, priority: true, assignee: true }),
  /** Email the requester that the new ticket exists. On by default. */
  notifyRequester: z.boolean().default(true),
  /** The notice's text; {{ticket.number}} and the other reply placeholders work. */
  noticeText: z.string().trim().min(1).max(5000).optional(),
  /** Set when an agent approves a split_ticket suggestion: the action is marked executed. */
  actionId: z.string().uuid().optional(),
});
export type SplitTicketInput = z.input<typeof SplitTicketInput>;

export const SplitDefaultsInput = z.object({
  number: z.number().int().positive(),
  messageIds: z.array(z.string().uuid()).max(500).optional(),
  excerptMessageId: z.string().uuid().optional(),
});
export type SplitDefaultsInputType = z.input<typeof SplitDefaultsInput>;

export type SplitResult = { newNumber: number; movedMessages: number; copiedFiles: number; warnings: string[] };

export type SplitDefaults = {
  subject: string;
  requesterEmail: string;
  /** Later messages from the same sender that "also move later messages" would add. */
  laterFromSender: number;
  noticeText: string;
  /** The original's details, for the "copy" checklist. */
  copyable: { team: string | null; category: string | null; tags: string[]; priority: string; assignee: string | null; custom: CustomValue[] };
  /** Files on the excerpt's message, to tick for copying. */
  files: { id: string; filename: string; size: number }[];
};

export const DEFAULT_SPLIT_NOTICE =
  "We've opened ticket #{{ticket.number}} for \"{{ticket.subject}}\" so we can track it separately. Reply to this email to add anything about it.";

// ---------------------------------------------------------------------------
// Shared reads
// ---------------------------------------------------------------------------

type MessageRow = typeof messages.$inferSelect;

/** Load the original and check the actor may split it. Locks the row inside a transaction. */
async function loadOriginal(tx: Tx, actor: Actor, number: number, lock: boolean) {
  const query = tx.select().from(tickets).where(eq(tickets.number, number));
  // FOR NO KEY UPDATE: see lib/services/ticket-lock.ts.
  const [ticket] = lock ? await query.for("no key update") : await query;
  const missing = `Ticket #${number} not found`;
  if (!ticket) throw new NotFound(missing);
  assertCan(actor, "ticket.read", { requesterId: ticket.requesterId });
  await assertTicketVisible(actor, ticket, tx, missing);
  assertCan(actor, "ticket.split", { requesterId: ticket.requesterId });
  if (ticket.mergedIntoId) throw new Conflict(`#${number} was merged into another ticket; split from that ticket instead`);
  if (ticket.status === "closed") throw new Conflict(`#${number} is closed and can't be split`);
  // A runbook's own conversation and its tasks belong to the runbook's checklist.
  if (ticket.runbookId) throw new Conflict("Runbook tickets and their tasks can't be split");
  return ticket;
}

async function ticketMessages(tx: Tx, ticketId: string): Promise<MessageRow[]> {
  return tx.select().from(messages).where(eq(messages.ticketId, ticketId)).orderBy(asc(messages.createdAt), asc(messages.id));
}

/** Who wrote a message, for "later messages from this sender": the person, else the address. */
function senderKey(m: MessageRow): string | null {
  if (m.authorId) return `user:${m.authorId}`;
  if (m.fromAddress) return `address:${normalizeAddress(m.fromAddress)}`;
  return null;
}

/** The chosen messages, plus (if asked) every later message from the same senders. */
function messagesToMove(all: MessageRow[], chosenIds: string[], includeLater: boolean): MessageRow[] {
  const chosen = new Set(chosenIds.map((id) => id.toLowerCase()));
  if (includeLater) {
    // Each sender's earliest chosen message is where "later" starts.
    const startBySender = new Map<string, number>();
    all.forEach((m, index) => {
      const key = senderKey(m);
      if (key && chosen.has(m.id) && !startBySender.has(key)) startBySender.set(key, index);
    });
    all.forEach((m, index) => {
      const key = senderKey(m);
      const start = key ? startBySender.get(key) : undefined;
      if (start !== undefined && index > start) chosen.add(m.id);
    });
  }
  return all.filter((m) => chosen.has(m.id));
}

// ---------------------------------------------------------------------------
// Defaults for the dialog
// ---------------------------------------------------------------------------

/** What the split dialog starts with. Read-only; split() checks everything again. */
export async function splitDefaults(actor: Actor, input: z.input<typeof SplitDefaultsInput>): Promise<SplitDefaults> {
  const data = parseInput(SplitDefaultsInput, input);
  const db = getDb();
  return db.transaction(async (tx) => {
    const original = await loadOriginal(tx, actor, data.number, false);
    const all = await ticketMessages(tx, original.id);
    const chosen = data.messageIds?.length ? messagesToMove(all, data.messageIds, false) : [];
    const withLater = data.messageIds?.length ? messagesToMove(all, data.messageIds, true) : [];
    const source = data.excerptMessageId ? all.find((m) => m.id === data.excerptMessageId) : chosen.find((m) => m.direction === "in");
    const requesterId = source?.direction === "in" && source.authorId ? source.authorId : original.requesterId;
    const [requester] = await tx.select({ email: users.email }).from(users).where(eq(users.id, requesterId));
    const defs = await activeTicketFields(tx);
    const people = await tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, [original.assigneeId].filter((id): id is string => Boolean(id))));
    const [team] = original.teamId ? await tx.select({ name: teams.name }).from(teams).where(eq(teams.id, original.teamId)) : [];
    const files = data.excerptMessageId
      ? await tx
          .select({ id: attachments.id, filename: attachments.filename, size: attachments.size })
          .from(attachments)
          .where(eq(attachments.messageId, data.excerptMessageId))
          .orderBy(asc(attachments.createdAt))
      : [];
    return {
      // Messages carry no subject of their own, so this is usually "Split from #123: ...".
      subject: data.excerptMessageId ? "" : defaultSplitSubject(null, original),
      requesterEmail: requester?.email ?? "",
      laterFromSender: Math.max(0, withLater.length - chosen.length),
      noticeText: DEFAULT_SPLIT_NOTICE,
      copyable: {
        team: team?.name ?? null,
        category: original.category,
        tags: original.tags,
        priority: original.priority,
        assignee: people[0]?.name ?? null,
        custom: customValues(defs, original.custom),
      },
      files,
    };
  });
}

// ---------------------------------------------------------------------------
// Split
// ---------------------------------------------------------------------------

/**
 * Split a ticket. With `actionId` (an agent approving a split_ticket
 * suggestion) the action is marked executed in the same transaction.
 * Emails and the AI follow-up are only queued; the caller runs them after
 * commit (runPendingWork on both tickets), and the sweep retries failures.
 */
export async function split(actor: Actor, input: SplitTicketInput): Promise<SplitResult> {
  const data = parseInput(SplitTicketInput, input);
  assertCan(actor, "ticket.split");
  if (data.actionId) assertCan(actor, "actions.approve");
  if (data.mode === "messages" && !data.messageIds?.length) throw new ValidationFailed({ messageIds: "Choose at least one message to move" });
  if (data.mode === "excerpt" && !data.excerpt) throw new ValidationFailed({ excerpt: "Choose the text to split out" });

  const db = getDb();
  const outcome = await db.transaction(async (tx) => {
    const original = await loadOriginal(tx, actor, data.number, true);
    const all = await ticketMessages(tx, original.id);
    const warnings: string[] = [];

    // Work out what moves (or what is copied) and check the rules first.
    let moved: MessageRow[] = [];
    let source: MessageRow | undefined;
    if (data.mode === "messages") {
      const known = new Set(all.map((m) => m.id));
      const unknown = data.messageIds!.filter((id) => !known.has(id.toLowerCase()));
      if (unknown.length) throw new ValidationFailed({ messageIds: `Some messages aren't on #${original.number}` });
      moved = messagesToMove(all, data.messageIds!, data.includeLaterFromSender);
      if (all[0] && moved.some((m) => m.id === all[0].id)) {
        throw new ValidationFailed({ messageIds: "The first message can't move: the ticket would lose where it started. Split a piece of it instead, or clone the ticket." });
      }
      if (moved.length >= all.length) throw new ValidationFailed({ messageIds: "At least one message has to stay on the original ticket" });
      // A reply whose email hasn't gone out yet would be sent from the wrong ticket.
      const sending = await tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.type, EMAIL_SEND_JOB), inArray(jobs.status, ["pending", "running"]), inArray(sql`${jobs.payload}->>'messageId'`, moved.map((m) => m.id))))
        .limit(1);
      if (sending.length) throw new Conflict(`A reply on #${original.number} is still sending. Try again in a moment.`);
      source = moved.find((m) => m.direction === "in");
    } else {
      source = all.find((m) => m.id === data.excerpt!.messageId.toLowerCase());
      if (!source) throw new ValidationFailed({ excerpt: `That message isn't on #${original.number}` });
      if (!isExcerptOf(data.excerpt!.text, source.bodyText, source.bodyHtmlSanitized ? htmlToText(source.bodyHtmlSanitized) : null)) {
        throw new ValidationFailed({ excerpt: "The excerpt must be text from the message, word for word" });
      }
    }

    // The requester: chosen in the dialog, else whoever wrote the moved or quoted email.
    const requester = data.requesterEmail
      ? await findOrCreateRequester(tx, data.requesterEmail)
      : await tx
          .select({ id: users.id, email: users.email, name: users.name })
          .from(users)
          .where(eq(users.id, source?.direction === "in" && source.authorId ? source.authorId : original.requesterId))
          .then((rows) => rows[0]);

    // Fields copied from the original, as ticked.
    const defs = await activeTicketFields(tx);
    const custom = copiedCustom(
      defs.map((d) => ({ key: d.key, dependsOn: d.dependsOn, archived: false })),
      original.custom,
      data.fields.custom,
    );
    // Open if an agent already answered in what moved; otherwise new.
    const answered = moved.some((m) => m.direction === "out" && m.visibility === "public");

    const created = await insertNewTicket(
      tx,
      actor,
      {
        subject: data.subject,
        requesterId: requester.id,
        channel: original.channel,
        status: answered ? "open" : "new",
        priority: data.fields.priority ? original.priority : "normal",
        category: data.fields.category ? original.category : null,
        tags: data.fields.tags ? original.tags : [],
        teamId: data.fields.team ? original.teamId : null,
        assigneeId: data.fields.assignee ? original.assigneeId : null,
        custom,
        // Content from a confidential ticket stays confidential.
        confidential: original.confidential,
        createdVia: "split",
      },
      data.mode === "messages"
        ? { fromTicketNumber: original.number, movedMessageIds: moved.map((m) => m.id) }
        : { fromTicketNumber: original.number, excerptFromMessageId: source!.id },
    );

    let planned: PlannedCopy[] = [];
    if (data.mode === "messages") {
      const ids = moved.map((m) => m.id);
      await tx.update(messages).set({ ticketId: created.id }).where(inArray(messages.id, ids));
      // Files travel with their message (inline pictures included).
      await tx.update(attachments).set({ ticketId: created.id }).where(inArray(attachments.messageId, ids));
      // Each moved message gets its message_added on the new ticket, carrying
      // the flags its original event had (replied by email, unverified...).
      const flags = await tx
        .select({ meta: ticketEvents.meta })
        .from(ticketEvents)
        .where(and(eq(ticketEvents.ticketId, original.id), eq(ticketEvents.type, "message_added"), inArray(sql`${ticketEvents.meta}->>'messageId'`, ids)));
      const flagsById = new Map(flags.map((f) => [String(f.meta.messageId), f.meta]));
      for (const m of moved) {
        await writeTicketEvent(tx, actor, {
          ticketId: created.id,
          type: "message_added",
          meta: { ...(flagsById.get(m.id) ?? {}), messageId: m.id, direction: m.direction, visibility: m.visibility, authorType: m.authorType, movedFrom: original.number },
        });
      }
    } else {
      // The excerpt: a copy, kept out of email threading (no Message-ID).
      const [excerptMessage] = await tx
        .insert(messages)
        .values({
          ticketId: created.id,
          channel: source!.channel,
          direction: source!.direction,
          visibility: source!.visibility,
          authorType: source!.authorType,
          authorId: source!.authorId,
          fromAddress: source!.fromAddress,
          bodyText: data.excerpt!.text,
        })
        .returning({ id: messages.id });
      const wanted = new Set((data.copyAttachmentIds ?? []).map((id) => id.toLowerCase()));
      const files = wanted.size ? await tx.select().from(attachments).where(eq(attachments.messageId, source!.id)) : [];
      const toCopy = files.filter((f) => wanted.has(f.id) && f.uploadedAt);
      if (toCopy.length !== wanted.size) throw new ValidationFailed({ copyAttachmentIds: "Only files on the quoted message can be copied" });
      if (toCopy.length) {
        const { getBlobStore } = await import("@/lib/adapters/blob");
        if (getBlobStore()) {
          planned = await planCopies(tx, { files: toCopy, target: { ticketId: created.id, messageId: excerptMessage.id }, keepInline: false, uploadedBy: actor.type === "user" ? actor.id : null });
        } else {
          warnings.push("Files weren't copied: no file storage is set up");
        }
      }
      await writeTicketEvent(tx, actor, {
        ticketId: created.id,
        type: "message_added",
        meta: {
          via: actor.type,
          messageId: excerptMessage.id,
          direction: source!.direction,
          visibility: source!.visibility,
          authorType: source!.authorType,
          excerptFrom: original.number,
          ...(planned.length ? { attachments: planned.map((p) => ({ id: p.copyId, filename: toCopy.find((f) => f.id === p.sourceId)!.filename })) } : {}),
        },
      });
    }

    // Both sides of the story: a link, a split event, and a note on the original.
    await addLinkInTx(tx, actor, { source: created, target: { id: original.id, number: original.number }, type: "split_from", meta: { mode: data.mode } });
    await writeTicketEvent(tx, actor, {
      ticketId: original.id,
      type: "split",
      meta: data.mode === "messages"
        ? { newTicketNumber: created.number, mode: "messages", movedMessageIds: moved.map((m) => m.id) }
        : { newTicketNumber: created.number, mode: "excerpt", excerptFromMessageId: source!.id },
    });
    const noteText =
      data.mode === "messages"
        ? `${moved.length === 1 ? "1 message was" : `${moved.length} messages were`} moved to #${created.number}.`
        : `An excerpt of a message was copied to #${created.number}.`;
    const [note] = await tx
      .insert(messages)
      .values({ ticketId: original.id, channel: original.channel, direction: "out", visibility: "internal", authorType: "system", bodyText: noteText })
      .returning({ id: messages.id });
    await writeTicketEvent(tx, actor, {
      ticketId: original.id,
      type: "message_added",
      meta: { via: actor.type, messageId: note.id, direction: "out", visibility: "internal", authorType: "system", splitNote: true },
    });

    // A fresh SLA for the new ticket. The original's clocks are left as they are.
    await syncSla(tx, actor, created.id);

    if (data.notifyRequester) {
      const ticketForTemplate = { number: created.number, subject: data.subject, status: answered ? "open" : "new", priority: data.fields.priority ? original.priority : "normal", category: data.fields.category ? original.category : null };
      const text = await renderNotice(tx, data.noticeText ?? DEFAULT_SPLIT_NOTICE, ticketForTemplate, requester);
      // Moved emails thread the notice by themselves; an excerpt's copy has
      // no Message-ID, so the notice replies to the email it was taken from.
      const inReplyTo = data.mode === "excerpt" ? source!.emailMessageId : null;
      const sent = await queueRequesterEmail(tx, actor, { ticket: created, channel: original.channel, requester, text, kind: "split_notice", inReplyTo });
      if (!sent.sent) warnings.push(`The requester wasn't emailed: ${sent.reason}`);
    }

    // After commit: the AI on the new ticket, and a fresh summary on the original.
    const eventKey = `split:${created.id}`;
    await queueCopyFollowup(tx, { ticketId: created.id, mode: "new", eventKey });
    await queueCopyFollowup(tx, { ticketId: original.id, mode: "summary", eventKey });

    if (data.actionId) await markActionExecuted(tx, actor, data.actionId, original.id, { newNumber: created.number });

    return { newNumber: created.number, movedMessages: moved.length, planned, warnings };
  });

  // Small file copies finish in this request; anything left is the sweep's.
  await runCopiesNow(outcome.planned).catch((err: unknown) => console.error("split: file copy will be retried", err));
  return { newNumber: outcome.newNumber, movedMessages: outcome.movedMessages, copiedFiles: outcome.planned.length, warnings: outcome.warnings };
}

/** An approved split_ticket suggestion: executed, by whom, with what result. */
async function markActionExecuted(tx: Tx, actor: Actor, actionId: string, ticketId: string, result: Record<string, unknown>): Promise<void> {
  if (actor.type !== "user" || !actor.id) throw new Forbidden("Only a person can approve a suggestion");
  const [action] = await tx.select().from(actions).where(eq(actions.id, actionId)).for("update");
  if (!action || action.ticketId !== ticketId || action.type !== "split_ticket") throw new NotFound("Suggestion not found");
  if (action.status !== "proposed" && action.status !== "approved") throw new Conflict("This suggestion was already handled");
  await tx
    .update(actions)
    .set({ status: "executed", approvedBy: actor.id, executedAt: new Date(), result })
    .where(eq(actions.id, actionId));
}
