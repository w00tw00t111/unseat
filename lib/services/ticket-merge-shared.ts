// Pieces shared by merge and unmerge (lib/services/ticket-merge.ts and
// ticket-unmerge.ts): loading and locking the tickets involved, checking the
// actor may see each one, and writing outbound notices.
//
// Locking order matters. Two agents merging overlapping sets at the same
// moment would deadlock if each locked "its" tickets in a different order,
// so every merge and unmerge locks ticket rows sorted by id, in one query.

import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { assertTicketVisible } from "@/lib/auth/ticket-access";
import { messages, teams, ticketRecipients, tickets, users } from "@/lib/db/schema";
import { normalizeAddress } from "@/lib/email/headers";
import { replyMessageId } from "@/lib/email/message-id";
import { NotFound } from "@/lib/errors";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import type { FieldDefForSchema } from "@/lib/fields/schema";
import { allowAutomaticReply, getSupportSender, queueEmailSend, type DbOrTx, type Tx } from "./messages";
import { activeTicketFields } from "./tickets";

/** Everything merge and unmerge read about a ticket. */
export const mergeTicketColumns = {
  id: tickets.id,
  number: tickets.number,
  subject: tickets.subject,
  status: tickets.status,
  priority: tickets.priority,
  category: tickets.category,
  tags: tickets.tags,
  custom: tickets.custom,
  channel: tickets.channel,
  requesterId: tickets.requesterId,
  requesterEmail: users.email,
  requesterName: users.name,
  assigneeId: tickets.assigneeId,
  teamId: tickets.teamId,
  teamName: teams.name,
  confidential: tickets.confidential,
  runbookId: tickets.runbookId,
  aiState: tickets.aiState,
  mergedIntoId: tickets.mergedIntoId,
  mergedAt: tickets.mergedAt,
  slaPausedAt: tickets.slaPausedAt,
  slaPausedSeconds: tickets.slaPausedSeconds,
  firstResponseDueAt: tickets.firstResponseDueAt,
  resolutionDueAt: tickets.resolutionDueAt,
  firstResponseBreached: tickets.firstResponseBreached,
  resolutionBreached: tickets.resolutionBreached,
  createdAt: tickets.createdAt,
};

export type MergeTicket = {
  [K in keyof typeof mergeTicketColumns]: (typeof mergeTicketColumns)[K]["_"]["data"] | (K extends "teamName" ? null : never);
};

function ticketSelect(db: DbOrTx) {
  return db.select(mergeTicketColumns).from(tickets).innerJoin(users, eq(users.id, tickets.requesterId)).leftJoin(teams, eq(teams.id, tickets.teamId));
}

/** Tickets by number, without access checks. Missing numbers are simply absent. */
export async function ticketsByNumber(db: DbOrTx, numbers: number[]): Promise<MergeTicket[]> {
  if (numbers.length === 0) return [];
  return (await ticketSelect(db).where(inArray(tickets.number, numbers))) as MergeTicket[];
}

export async function ticketById(db: DbOrTx, id: string): Promise<MergeTicket | undefined> {
  const [row] = await ticketSelect(db).where(eq(tickets.id, id));
  return row as MergeTicket | undefined;
}

/**
 * Lock ticket rows for the rest of the transaction, always sorted by id so
 * two overlapping merges wait for each other instead of deadlocking.
 */
export async function lockTickets(tx: Tx, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  // FOR NO KEY UPDATE, in id order: see lib/services/ticket-lock.ts.
  await tx.select({ id: tickets.id }).from(tickets).where(inArray(tickets.id, ids)).orderBy(asc(tickets.id)).for("no key update");
}

/**
 * The actor may read this ticket and see it (team, assignee, collaborator,
 * confidential rule). A ticket they can't see is "not found", like one that
 * doesn't exist, so a merge never reveals another department's tickets.
 */
export async function assertVisible(db: DbOrTx, actor: Actor, ticket: MergeTicket): Promise<void> {
  const missing = `Ticket #${ticket.number} not found`;
  assertCan(actor, "ticket.read", { requesterId: ticket.requesterId });
  await assertTicketVisible(actor, ticket, db, missing);
}

export function notFound(number: number): NotFound {
  return new NotFound(`Ticket #${number} not found`);
}

/** Active custom ticket fields, shaped for the merge plan and the value formatter. */
export async function fieldDefs(db: DbOrTx): Promise<FieldDefForSchema[]> {
  const defs = await activeTicketFields(db);
  return defs.map((d) => ({ key: d.key, label: d.label, type: d.type, options: d.options, dependsOn: d.dependsOn, archived: d.archivedAt !== null }));
}

/** "#102", "#102 and #103", "#102, #103 and #104". */
export function numberList(numbers: number[]): string {
  const tags = numbers.map((n) => `#${n}`);
  return tags.length <= 1 ? (tags[0] ?? "") : `${tags.slice(0, -1).join(", ")} and ${tags[tags.length - 1]}`;
}

/**
 * The email a notice threads under, so it lands in the conversation the
 * requester already has: their newest email on the ticket, or else our
 * newest email to them. Null when the ticket was never emailed (opened by an
 * agent and never answered): the requester has no thread to land in.
 */
export async function threadMessageId(db: DbOrTx, ticketId: string): Promise<string | null> {
  const [row] = await db
    .select({ emailMessageId: messages.emailMessageId })
    .from(messages)
    .where(and(eq(messages.ticketId, ticketId), eq(messages.visibility, "public"), sql`${messages.emailMessageId} is not null`))
    .orderBy(sql`(${messages.direction} = 'in') desc`, desc(messages.createdAt))
    .limit(1);
  return row?.emailMessageId ?? null;
}

/**
 * Store and queue one notice email on a ticket, as a public outbound message.
 * With `inReplyTo`, the email goes only to `to` and threads under that
 * Message-ID (a merge notice to a secondary requester, in their old thread;
 * deliverOutboundMessage treats a system message with In-Reply-To that way).
 * Without it, it's an ordinary reply to the ticket's requester, so `to` must
 * be that requester.
 *
 * Loop protection (allowAutomaticReply) applies: no-reply senders, our own
 * addresses and senders already emailed too often this hour are skipped.
 * Returns the message id, or the reason it was skipped.
 */
export async function queueNotice(
  tx: Tx,
  actor: Actor,
  input: { ticket: { id: string; number: number; channel: MergeTicket["channel"] }; to: { address: string; name: string }; text: string; inReplyTo?: string | null; via: string },
): Promise<{ messageId: string } | { skipped: string }> {
  const sender = await getSupportSender(tx);
  const allowed = await allowAutomaticReply(tx, sender, input.to.address);
  if (!allowed.ok) return { skipped: allowed.reason };
  const [message] = await tx
    .insert(messages)
    .values({
      ticketId: input.ticket.id,
      channel: input.ticket.channel,
      direction: "out",
      visibility: "public",
      authorType: "system",
      authorId: null,
      fromAddress: sender.address,
      to: [{ address: normalizeAddress(input.to.address), name: input.to.name }],
      bodyText: input.text,
      emailMessageId: replyMessageId(input.ticket.number, sender.domain),
      inReplyTo: input.inReplyTo ?? null,
    })
    .returning({ id: messages.id });
  await queueEmailSend(tx, { messageId: message.id, ticketId: input.ticket.id });
  await writeTicketEvent(tx, actor, {
    ticketId: input.ticket.id,
    type: "message_added",
    meta: { via: input.via, messageId: message.id, direction: "out", visibility: "public", authorType: "system", to: input.to.address },
  });
  return { messageId: message.id };
}

/** Active extra recipients of a ticket (ticket_recipients without removed_at). */
export async function recipientsOf(db: DbOrTx, ticketIds: string[]): Promise<{ ticketId: string; address: string; name: string | null; reason: string }[]> {
  if (ticketIds.length === 0) return [];
  return db
    .select({ ticketId: ticketRecipients.ticketId, address: ticketRecipients.address, name: ticketRecipients.name, reason: ticketRecipients.reason })
    .from(ticketRecipients)
    .where(and(inArray(ticketRecipients.ticketId, ticketIds), isNull(ticketRecipients.removedAt)));
}
