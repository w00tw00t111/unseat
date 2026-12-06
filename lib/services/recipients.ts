// Extra people who get public replies on a ticket (ticket_recipients).
//
// A public reply always goes to the requester plus whoever they CC'd on their
// latest email. That misses people: someone CC'd on an earlier email only, or
// the requester of a ticket that was merged into this one. This list closes
// the gap. Agents add and remove people from the ticket sidebar; a merge adds
// the merged ticket's requester (addRecipientInTx).
//
// Who may change the list is its own permission, "ticket.recipients": adding
// an address copies that person on every future reply, so the AI and
// workflows may not (Rule 8; text in an email could otherwise ask for it).
//
// Rows are never deleted: removing someone sets removed_at, so the history of
// who was on the ticket survives. Every add and remove writes a ticket event
// (Rule 6). Recipients also count as participants for the "[#123]" subject
// token, so their replies thread onto the ticket (lib/services/intake.ts).

import "server-only";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { assertTicketVisible } from "@/lib/auth/ticket-access";
import { getDb } from "@/lib/db/client";
import { ticketRecipients, tickets, users } from "@/lib/db/schema";
import { TICKET_RECIPIENT_REASONS } from "@/lib/db/schema/enums";
import { normalizeAddress } from "@/lib/email/headers";
import { Conflict, NotFound, ValidationFailed } from "@/lib/errors";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { getSupportSender, isOwnAddress, type DbOrTx, type Tx } from "./messages";
import { parseInput } from "./shared";

export type RecipientReason = (typeof TICKET_RECIPIENT_REASONS)[number];

// The same shape check the email header parser uses: something@something.
const Address = z
  .string()
  .trim()
  .max(320)
  .transform(normalizeAddress)
  .refine((a) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a), "Enter an email address like name@example.com");

export const ListRecipientsInput = z.object({ number: z.number().int().positive() });
export const AddRecipientInput = z.object({
  number: z.number().int().positive(),
  address: Address,
  name: z.string().trim().max(200).optional(),
});
// Looser than Address: removing must work for any stored row, including one a
// merge copied from an older user record.
export const RemoveRecipientInput = z.object({
  number: z.number().int().positive(),
  address: z.string().trim().min(1).max(320).transform(normalizeAddress),
});

export type RecipientDto = {
  address: string;
  name: string | null;
  reason: RecipientReason;
  addedAt: string;
};

/** Why addRecipientInTx did not add someone. */
export type RecipientSkip = "own_address" | "requester" | "already_added";

const ticketColumns = {
  id: tickets.id,
  number: tickets.number,
  requesterId: tickets.requesterId,
  teamId: tickets.teamId,
  assigneeId: tickets.assigneeId,
  confidential: tickets.confidential,
  mergedIntoId: tickets.mergedIntoId,
};

/** The ticket, if this actor may see it (NotFound otherwise, like a missing number). */
async function visibleTicket(db: DbOrTx, actor: Actor, number: number) {
  const [ticket] = await db.select(ticketColumns).from(tickets).where(eq(tickets.number, number));
  const missing = `Ticket #${number} not found`;
  if (!ticket) throw new NotFound(missing);
  assertCan(actor, "ticket.read", { requesterId: ticket.requesterId });
  await assertTicketVisible(actor, ticket, db, missing);
  return ticket;
}

/**
 * Adds one person inside the caller's transaction. Skips (and says why) our
 * own addresses, the ticket's requester and anyone already on the list. A
 * person who was removed earlier is added back. Writes recipient_added.
 *
 * Does no permission check: the caller must check first (addRecipient checks
 * "ticket.recipients"; a merge checks "ticket.merge").
 */
export async function addRecipientInTx(
  tx: Tx,
  actor: Actor,
  ticketId: string,
  input: { address: string; name?: string | null; reason: RecipientReason; meta?: Record<string, unknown> },
): Promise<{ added: true; address: string } | { added: false; address: string; skipped: RecipientSkip }> {
  const address = normalizeAddress(input.address);
  // Mail to our own address would loop back in as a new email.
  if (isOwnAddress(await getSupportSender(tx), address)) return { added: false, address, skipped: "own_address" };
  const [ticket] = await tx
    .select({ requesterEmail: users.email })
    .from(tickets)
    .innerJoin(users, eq(users.id, tickets.requesterId))
    .where(eq(tickets.id, ticketId));
  if (!ticket) throw new NotFound("Ticket not found");
  if (normalizeAddress(ticket.requesterEmail) === address) return { added: false, address, skipped: "requester" };

  const name = input.name?.trim() || null;
  const now = new Date();
  const addedBy = { addedByType: actor.type, addedBy: actor.id, reason: input.reason, name, removedAt: null, updatedAt: now };
  // Insert, or bring back a removed row. An active row is left alone (the
  // where clause), so nothing is returned and nothing is logged twice.
  const [row] = await tx
    .insert(ticketRecipients)
    .values({ ticketId, address, ...addedBy })
    .onConflictDoUpdate({
      target: [ticketRecipients.ticketId, ticketRecipients.address],
      set: addedBy,
      setWhere: sql`${ticketRecipients.removedAt} is not null`,
    })
    .returning({ address: ticketRecipients.address });
  if (!row) return { added: false, address, skipped: "already_added" };

  await writeTicketEvent(tx, actor, {
    ticketId,
    type: "recipient_added",
    field: "recipients",
    newValue: address,
    meta: { ...(name ? { name } : {}), reason: input.reason, ...input.meta },
  });
  return { added: true, address };
}

/**
 * Removes one person inside the caller's transaction (sets removed_at).
 * Returns false when they weren't on the list. Writes recipient_removed.
 * Does no permission check, like addRecipientInTx.
 */
export async function removeRecipientInTx(
  tx: Tx,
  actor: Actor,
  ticketId: string,
  address: string,
  meta: Record<string, unknown> = {},
): Promise<boolean> {
  const normalized = normalizeAddress(address);
  const [row] = await tx
    .update(ticketRecipients)
    .set({ removedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(ticketRecipients.ticketId, ticketId), eq(ticketRecipients.address, normalized), isNull(ticketRecipients.removedAt)))
    .returning({ address: ticketRecipients.address });
  if (!row) return false;
  await writeTicketEvent(tx, actor, { ticketId, type: "recipient_removed", field: "recipients", oldValue: normalized, meta });
  return true;
}

/** Active recipients of a ticket (by id), oldest first. Used by reply sending and threading. */
export async function activeRecipients(db: DbOrTx, ticketId: string): Promise<{ address: string; name: string | null }[]> {
  return db
    .select({ address: ticketRecipients.address, name: ticketRecipients.name })
    .from(ticketRecipients)
    .where(and(eq(ticketRecipients.ticketId, ticketId), isNull(ticketRecipients.removedAt)))
    .orderBy(asc(ticketRecipients.createdAt), asc(ticketRecipients.address));
}

/** Everyone on the ticket's extra reply list, in the order they were added. */
export async function listRecipients(actor: Actor, input: z.input<typeof ListRecipientsInput>): Promise<RecipientDto[]> {
  const { number } = parseInput(ListRecipientsInput, input);
  const db = getDb();
  const ticket = await visibleTicket(db, actor, number);
  const rows = await db
    .select({ address: ticketRecipients.address, name: ticketRecipients.name, reason: ticketRecipients.reason, addedAt: ticketRecipients.createdAt })
    .from(ticketRecipients)
    .where(and(eq(ticketRecipients.ticketId, ticket.id), isNull(ticketRecipients.removedAt)))
    .orderBy(asc(ticketRecipients.createdAt), asc(ticketRecipients.address));
  return rows.map((r) => ({ ...r, addedAt: r.addedAt.toISOString() }));
}

/** Add someone to future public replies on this ticket. */
export async function addRecipient(actor: Actor, input: z.input<typeof AddRecipientInput>): Promise<RecipientDto> {
  const data = parseInput(AddRecipientInput, input);
  return getDb().transaction(async (tx) => {
    const ticket = await visibleTicket(tx, actor, data.number);
    assertCan(actor, "ticket.recipients", { requesterId: ticket.requesterId });
    // A merged ticket's conversation lives on its primary; replies go from there.
    if (ticket.mergedIntoId) throw new Conflict(`Ticket #${ticket.number} was merged into another ticket; add people there`);
    const result = await addRecipientInTx(tx, actor, ticket.id, { address: data.address, name: data.name, reason: "agent" });
    if (!result.added) {
      const why: Record<RecipientSkip, string> = {
        own_address: "That's one of our own support addresses",
        requester: "That's the ticket's requester, who already gets every reply",
        already_added: "Already on this ticket",
      };
      throw new ValidationFailed({ address: why[result.skipped] });
    }
    const [row] = await tx
      .select({ address: ticketRecipients.address, name: ticketRecipients.name, reason: ticketRecipients.reason, addedAt: ticketRecipients.createdAt })
      .from(ticketRecipients)
      .where(and(eq(ticketRecipients.ticketId, ticket.id), eq(ticketRecipients.address, result.address)));
    return { ...row, addedAt: row.addedAt.toISOString() };
  });
}

/** Stop sending this ticket's public replies to someone. */
export async function removeRecipient(actor: Actor, input: z.input<typeof RemoveRecipientInput>): Promise<{ removed: boolean }> {
  const data = parseInput(RemoveRecipientInput, input);
  return getDb().transaction(async (tx) => {
    const ticket = await visibleTicket(tx, actor, data.number);
    assertCan(actor, "ticket.recipients", { requesterId: ticket.requesterId });
    return { removed: await removeRecipientInTx(tx, actor, ticket.id, data.address) };
  });
}
