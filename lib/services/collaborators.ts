// People added to a ticket (collaborators). Being added lets an agent see a
// ticket outside their teams (lib/auth/ticket-access.ts), and emails them
// once. Anyone who can see and work a ticket may add or remove people,
// themselves included. Every add and remove writes a ticket event (Rule 6).
//
// Two ways in: "Add people" in the ticket sidebar, and an @mention in an
// internal note (tickets.addNote calls addCollaboratorsInTx).

import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { assertTicketVisible } from "@/lib/auth/ticket-access";
import { getDb } from "@/lib/db/client";
import { ticketCollaborators, tickets, users } from "@/lib/db/schema";
import { NotFound, ValidationFailed } from "@/lib/errors";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import type { DbOrTx, Tx } from "./messages";
import { queueAgentNotification } from "./notifications";
import { parseInput } from "./shared";

export const CollaboratorsInput = z.object({ number: z.number().int().positive() });
export const CollaboratorInput = z.object({ number: z.number().int().positive(), userId: z.string().uuid() });

export type CollaboratorDto = {
  id: string;
  name: string;
  email: string;
  addedBy: { id: string; name: string } | null;
  addedAt: string;
};

/** The ticket, if this actor may see it (NotFound otherwise, like a missing number). */
async function visibleTicket(db: DbOrTx, actor: Actor, number: number) {
  const [ticket] = await db
    .select({ id: tickets.id, number: tickets.number, requesterId: tickets.requesterId, teamId: tickets.teamId, assigneeId: tickets.assigneeId })
    .from(tickets)
    .where(eq(tickets.number, number));
  const missing = `Ticket #${number} not found`;
  if (!ticket) throw new NotFound(missing);
  assertCan(actor, "ticket.read", { requesterId: ticket.requesterId });
  await assertTicketVisible(actor, ticket, db, missing);
  return ticket;
}

/** Everyone added to the ticket, in the order they were added. */
export async function listCollaborators(actor: Actor, input: z.input<typeof CollaboratorsInput>): Promise<CollaboratorDto[]> {
  const { number } = parseInput(CollaboratorsInput, input);
  const db = getDb();
  const ticket = await visibleTicket(db, actor, number);
  assertCan(actor, "ticket.update", { requesterId: ticket.requesterId });
  const adders = alias(users, "adders");
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      addedById: adders.id,
      addedByName: adders.name,
      addedAt: ticketCollaborators.createdAt,
    })
    .from(ticketCollaborators)
    .innerJoin(users, eq(users.id, ticketCollaborators.userId))
    .leftJoin(adders, eq(adders.id, ticketCollaborators.addedBy))
    .where(eq(ticketCollaborators.ticketId, ticket.id))
    .orderBy(asc(ticketCollaborators.createdAt), asc(users.name));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    email: r.email,
    addedBy: r.addedById && r.addedByName ? { id: r.addedById, name: r.addedByName } : null,
    addedAt: r.addedAt.toISOString(),
  }));
}

/**
 * Adds people inside the caller's transaction: skips anyone already added,
 * writes collaborator_added for each new one, and queues their email. The
 * email's key is per ticket and person, so being removed and added again
 * never emails twice. Returns the people actually added.
 */
export async function addCollaboratorsInTx(
  tx: Tx,
  actor: Actor,
  ticket: { id: string; number: number },
  userIds: string[],
): Promise<{ id: string; name: string }[]> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return [];
  const people = await tx
    .select({ id: users.id, name: users.name, role: users.role })
    .from(users)
    .where(inArray(users.id, ids));
  const staff = people.filter((p) => p.role === "agent" || p.role === "admin");
  if (staff.length === 0) return [];

  const added = await tx
    .insert(ticketCollaborators)
    .values(staff.map((p) => ({ ticketId: ticket.id, userId: p.id, addedBy: actor.type === "user" ? actor.id : null })))
    .onConflictDoNothing()
    .returning({ userId: ticketCollaborators.userId });

  for (const { userId } of added) {
    const person = staff.find((p) => p.id === userId)!;
    await writeTicketEvent(tx, actor, {
      ticketId: ticket.id,
      type: "collaborator_added",
      field: "collaborators",
      newValue: userId,
      meta: { name: person.name },
    });
    // Adding yourself needs no email.
    if (userId !== actor.id) {
      await queueAgentNotification(tx, {
        userId,
        ticketId: ticket.id,
        ticketNumber: ticket.number,
        type: "collaborator_added",
        idempotencyKey: `collaborator_added:${ticket.id}:${userId}`,
      });
    }
  }
  return added.map((a) => ({ id: a.userId, name: staff.find((p) => p.id === a.userId)!.name }));
}

/** "Add people": adds one agent or admin to the ticket. Adding someone already on it changes nothing. */
export async function addCollaborator(actor: Actor, input: z.input<typeof CollaboratorInput>): Promise<{ added: boolean }> {
  const { number, userId } = parseInput(CollaboratorInput, input);
  return getDb().transaction(async (tx) => {
    const ticket = await visibleTicket(tx, actor, number);
    assertCan(actor, "ticket.update", { requesterId: ticket.requesterId });
    const [person] = await tx.select({ role: users.role }).from(users).where(eq(users.id, userId));
    if (!person || (person.role !== "agent" && person.role !== "admin")) {
      throw new ValidationFailed({ userId: "Only agents and admins can be added to a ticket" });
    }
    const added = await addCollaboratorsInTx(tx, actor, ticket, [userId]);
    return { added: added.length > 0 };
  });
}

/** Takes someone off the ticket. Removing yourself is allowed (you may lose sight of it). */
export async function removeCollaborator(actor: Actor, input: z.input<typeof CollaboratorInput>): Promise<{ removed: boolean }> {
  const { number, userId } = parseInput(CollaboratorInput, input);
  return getDb().transaction(async (tx) => {
    const ticket = await visibleTicket(tx, actor, number);
    assertCan(actor, "ticket.update", { requesterId: ticket.requesterId });
    const removed = await tx
      .delete(ticketCollaborators)
      .where(and(eq(ticketCollaborators.ticketId, ticket.id), eq(ticketCollaborators.userId, userId)))
      .returning({ userId: ticketCollaborators.userId });
    if (removed.length === 0) return { removed: false };
    const [person] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId));
    await writeTicketEvent(tx, actor, {
      ticketId: ticket.id,
      type: "collaborator_removed",
      field: "collaborators",
      oldValue: userId,
      meta: { name: person?.name ?? null },
    });
    return { removed: true };
  });
}
