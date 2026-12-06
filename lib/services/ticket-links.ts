// Typed links between two tickets (ticket_links).
//
// A runbook ticket is `parent_of` each of its task tickets
// (lib/services/runbooks.ts). Agents link tickets by hand as `related` or
// `duplicate_of` (a lighter step than merging: both stay open). Merge, split
// and clone add their own types, which only those operations create and
// remove. The type list is a code constant (TICKET_LINK_TYPES), so a new
// type is not a migration.
//
// Links are never deleted: removing one sets removed_at. Adding or removing a
// link writes an event on both tickets (Rule 6), so each ticket's timeline
// tells its side of the story.

import "server-only";
import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { assertTicketVisible, ticketAccessWhere } from "@/lib/auth/ticket-access";
import { getDb } from "@/lib/db/client";
import { ticketLinks, tickets } from "@/lib/db/schema";
import { TICKET_LINK_TYPES } from "@/lib/db/schema/enums";
import { Conflict, NotFound, ValidationFailed } from "@/lib/errors";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import type { DbOrTx, Tx } from "./messages";
import { parseInput } from "./shared";
import { linkLabel } from "./ticket-links-labels";

export type TicketLinkType = (typeof TICKET_LINK_TYPES)[number];

/** Types a person may add or remove by hand. */
export const MANUAL_LINK_TYPES = ["related", "duplicate_of", "parent_of"] as const satisfies readonly TicketLinkType[];

/** Types only their own operation creates or removes (merge, split, clone). */
export const SYSTEM_LINK_TYPES = ["merged_into", "split_from", "cloned_from"] as const satisfies readonly TicketLinkType[];

export const ListLinksInput = z.object({ number: z.number().int().positive() });
export const AddLinkInput = z.object({
  number: z.number().int().positive(),
  otherNumber: z.number().int().positive(),
  type: z.enum(MANUAL_LINK_TYPES),
});
export const RemoveLinkInput = z.object({ number: z.number().int().positive(), linkId: z.string().uuid() });

export type TicketLinkDto = {
  id: string;
  type: TicketLinkType;
  /** "outgoing": this ticket is the source (this ticket is parent_of the other). */
  direction: "outgoing" | "incoming";
  /** How the link reads from this ticket, e.g. "Duplicate of" or "Split off". */
  label: string;
  /**
   * The ticket at the other end, or null when this actor can't see it (it is
   * in another department). The panel shows "a ticket you can't see": the
   * link is real, but its number and subject are not this actor's to read.
   */
  other: { number: number; subject: string; status: string; merged: boolean } | null;
  createdAt: string;
  /** False for links only their own operation may remove (system types, a runbook's tasks, hidden tickets). */
  removable: boolean;
};

type TicketRef = { id: string; number: number };

const ticketAccessColumns = {
  id: tickets.id,
  number: tickets.number,
  subject: tickets.subject,
  status: tickets.status,
  requesterId: tickets.requesterId,
  teamId: tickets.teamId,
  assigneeId: tickets.assigneeId,
  confidential: tickets.confidential,
  mergedIntoId: tickets.mergedIntoId,
};

/** The ticket, if this actor may see and work it (NotFound otherwise). */
async function workableTicket(db: DbOrTx, actor: Actor, number: number) {
  const [ticket] = await db.select(ticketAccessColumns).from(tickets).where(eq(tickets.number, number));
  const missing = `Ticket #${number} not found`;
  if (!ticket) throw new NotFound(missing);
  assertCan(actor, "ticket.read", { requesterId: ticket.requesterId });
  await assertTicketVisible(actor, ticket, db, missing);
  return ticket;
}

/**
 * Link two tickets inside the caller's transaction, with an event on each.
 * Returns the link id, or null when the same active link already exists.
 */
export async function addLinkInTx(
  tx: Tx,
  actor: Actor,
  input: { source: TicketRef; target: TicketRef; type: TicketLinkType; meta?: Record<string, unknown> },
): Promise<string | null> {
  const { source, target, type } = input;
  if (source.id === target.id) throw new ValidationFailed({ otherNumber: "A ticket can't be linked to itself" });
  const [row] = await tx
    .insert(ticketLinks)
    .values({ sourceId: source.id, targetId: target.id, type, createdByType: actor.type, createdBy: actor.id, meta: input.meta ?? {} })
    .onConflictDoNothing()
    .returning({ id: ticketLinks.id });
  if (!row) return null;
  await writeTicketEvent(tx, actor, { ticketId: source.id, type: "link_added", meta: { linkId: row.id, type, direction: "outgoing", otherNumber: target.number } });
  await writeTicketEvent(tx, actor, { ticketId: target.id, type: "link_added", meta: { linkId: row.id, type, direction: "incoming", otherNumber: source.number } });
  return row.id;
}

/** Active links on a ticket, both directions, leaving out tickets this actor can't see. */
export async function listLinks(actor: Actor, input: z.input<typeof ListLinksInput>): Promise<TicketLinkDto[]> {
  const { number } = parseInput(ListLinksInput, input);
  const db = getDb();
  const ticket = await workableTicket(db, actor, number);
  const other = alias(tickets, "other_ticket");
  const rows = await db
    .select({
      id: ticketLinks.id,
      type: ticketLinks.type,
      sourceId: ticketLinks.sourceId,
      meta: ticketLinks.meta,
      createdAt: ticketLinks.createdAt,
      other: { id: other.id, number: other.number, subject: other.subject, status: other.status, mergedIntoId: other.mergedIntoId },
    })
    .from(ticketLinks)
    .innerJoin(other, or(and(eq(ticketLinks.sourceId, ticket.id), eq(other.id, ticketLinks.targetId)), and(eq(ticketLinks.targetId, ticket.id), eq(other.id, ticketLinks.sourceId))))
    .where(and(isNull(ticketLinks.removedAt), or(eq(ticketLinks.sourceId, ticket.id), eq(ticketLinks.targetId, ticket.id))))
    .orderBy(asc(ticketLinks.createdAt), asc(other.number));

  // The access rule is SQL on `tickets`, so ask it which of the other tickets this actor may see.
  const otherIds = rows.map((r) => r.other.id);
  const visible = otherIds.length
    ? new Set((await db.select({ id: tickets.id }).from(tickets).where(and(inArray(tickets.id, otherIds), ticketAccessWhere(actor)))).map((r) => r.id))
    : new Set<string>();
  return rows.map((r) => {
    const direction = r.sourceId === ticket.id ? "outgoing" : "incoming";
    const seen = visible.has(r.other.id);
    return {
      id: r.id,
      type: r.type,
      direction,
      label: linkLabel(r.type, direction),
      other: seen ? { number: r.other.number, subject: r.other.subject, status: r.other.status, merged: r.other.mergedIntoId !== null } : null,
      createdAt: r.createdAt.toISOString(),
      // Removing changes the other ticket too, so it needs to be visible.
      removable: seen && isRemovable(r.type, r.meta),
    };
  });
}

function isRemovable(type: TicketLinkType, meta: Record<string, unknown>): boolean {
  if ((SYSTEM_LINK_TYPES as readonly string[]).includes(type)) return false;
  // A runbook's task stays linked to it; cancelling the runbook is the way out.
  return !meta.runbookId;
}

/** A merged ticket is closed and its conversation lives on the primary: link that one instead. */
async function assertNotMerged(db: DbOrTx, ticket: { number: number; mergedIntoId: string | null }) {
  if (!ticket.mergedIntoId) return;
  const [primary] = await db.select({ number: tickets.number }).from(tickets).where(eq(tickets.id, ticket.mergedIntoId));
  throw new Conflict(`Ticket #${ticket.number} was merged into #${primary?.number ?? "another ticket"}; link that ticket instead`);
}

/** Link this ticket to another by hand (this ticket is the source). */
export async function addLink(actor: Actor, input: z.input<typeof AddLinkInput>): Promise<{ id: string }> {
  const data = parseInput(AddLinkInput, input);
  const db = getDb();
  return db.transaction(async (tx) => {
    const source = await workableTicket(tx, actor, data.number);
    const target = await workableTicket(tx, actor, data.otherNumber);
    assertCan(actor, "ticket.link", { requesterId: source.requesterId });
    assertCan(actor, "ticket.link", { requesterId: target.requesterId });
    if (source.id === target.id) throw new ValidationFailed({ otherNumber: "A ticket can't be linked to itself" });
    await assertNotMerged(tx, source);
    await assertNotMerged(tx, target);
    // The same pair the other way round: each the parent (or duplicate) of
    // the other makes no sense, and "related" reads the same both ways, so
    // it is stored once.
    const [reverse] = await tx
      .select({ id: ticketLinks.id })
      .from(ticketLinks)
      .where(and(eq(ticketLinks.sourceId, target.id), eq(ticketLinks.targetId, source.id), eq(ticketLinks.type, data.type), isNull(ticketLinks.removedAt)));
    if (reverse) {
      throw new Conflict(
        data.type === "related"
          ? `Ticket #${source.number} is already related to #${target.number}`
          : `Ticket #${target.number} is already linked to #${source.number} the other way`,
      );
    }
    const id = await addLinkInTx(tx, actor, { source, target, type: data.type });
    if (!id) throw new Conflict(`Ticket #${source.number} is already linked to #${target.number}`);
    return { id };
  });
}

/** Unlink by hand: sets removed_at and writes link_removed on both tickets. */
export async function removeLink(actor: Actor, input: z.input<typeof RemoveLinkInput>): Promise<{ removed: boolean }> {
  const data = parseInput(RemoveLinkInput, input);
  const db = getDb();
  return db.transaction(async (tx) => {
    const ticket = await workableTicket(tx, actor, data.number);
    assertCan(actor, "ticket.link", { requesterId: ticket.requesterId });
    const [link] = await tx
      .select()
      .from(ticketLinks)
      .where(and(eq(ticketLinks.id, data.linkId), isNull(ticketLinks.removedAt), or(eq(ticketLinks.sourceId, ticket.id), eq(ticketLinks.targetId, ticket.id))));
    if (!link) return { removed: false };
    if (!isRemovable(link.type, link.meta)) throw new ValidationFailed({ linkId: "This link can't be removed by hand" });
    const otherId = link.sourceId === ticket.id ? link.targetId : link.sourceId;
    const [other] = await tx.select(ticketAccessColumns).from(tickets).where(eq(tickets.id, otherId));
    // Unlinking changes the other ticket too, so the actor must be able to see it.
    await assertTicketVisible(actor, other, tx, "Link not found");
    await tx.update(ticketLinks).set({ removedAt: new Date(), removedBy: actor.id, updatedAt: new Date() }).where(eq(ticketLinks.id, link.id));
    const source = link.sourceId === ticket.id ? ticket : other;
    const target = link.sourceId === ticket.id ? other : ticket;
    await writeTicketEvent(tx, actor, { ticketId: source.id, type: "link_removed", meta: { linkId: link.id, type: link.type, direction: "outgoing", otherNumber: target.number } });
    await writeTicketEvent(tx, actor, { ticketId: target.id, type: "link_removed", meta: { linkId: link.id, type: link.type, direction: "incoming", otherNumber: source.number } });
    return { removed: true };
  });
}
