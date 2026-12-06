// Tickets and teams (shown as departments): where a new ticket starts, who
// may hear about a ticket, and who keeps sight of it after a move. Teams
// themselves (the tree, members) are managed in ./teams.ts.
//
// Where a ticket starts, the same for every way a ticket is born:
// - an email: the default team (workflows and the AI may route it after);
// - an agent opening one for someone: the agent's first team, else the default.

import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import { userActor, type Actor, type Role } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { assertTicketVisible, loadCollaboratorIds, loadTicketAccess } from "@/lib/auth/ticket-access";
import { getDb } from "@/lib/db/client";
import { teamMembers, teams, tickets } from "@/lib/db/schema";
import { NotFound } from "@/lib/errors";
import type { DbOrTx } from "./messages";
import { defaultTeamId } from "./teams";

export { defaultTeamId };

/** The team a ticket opened by this person starts in: their first active team (by position, then name), else the default. */
export async function startingTeamId(db: DbOrTx, userId: string | null): Promise<string | null> {
  if (userId) {
    const [first] = await db
      .select({ id: teams.id })
      .from(teamMembers)
      .innerJoin(teams, eq(teams.id, teamMembers.teamId))
      .where(and(eq(teamMembers.userId, userId), isNull(teams.archivedAt)))
      .orderBy(asc(teams.position), asc(teams.name))
      .limit(1);
    if (first) return first.id;
  }
  return defaultTeamId(db);
}

/**
 * True when this person may see the ticket (the one rule in
 * lib/auth/ticket-access.ts). For emails: nobody is notified about a ticket
 * they can't see, and an agent's emailed reply only counts if they can see it.
 */
export async function userCanSeeTicket(
  db: DbOrTx,
  user: { id: string; role: Role },
  ticket: { id: string; teamId: string | null; assigneeId: string | null; requesterId?: string | null; confidential?: boolean },
): Promise<boolean> {
  return assertTicketVisible(userActor(user), ticket, db).then(
    () => true,
    (err: unknown) => {
      if (err instanceof NotFound) return false;
      throw err;
    },
  );
}

/**
 * For the move warning: the teams this actor could move the ticket to and
 * still see it, or "all" when a move never hides it from them (an admin,
 * its assignee, or someone added to it). The sidebar asks "You won't see
 * this ticket after moving it" for any other team.
 */
export async function teamsKeepingAccess(actor: Actor, input: { number: number }, db: DbOrTx = getDb()): Promise<"all" | string[]> {
  const [ticket] = await db
    .select({ id: tickets.id, requesterId: tickets.requesterId, teamId: tickets.teamId, assigneeId: tickets.assigneeId })
    .from(tickets)
    .where(eq(tickets.number, input.number));
  const missing = `Ticket #${input.number} not found`;
  if (!ticket) throw new NotFound(missing);
  assertCan(actor, "ticket.read", { requesterId: ticket.requesterId });
  await assertTicketVisible(actor, ticket, db, missing);

  const access = await loadTicketAccess(actor, db);
  if (access.kind === "all") return "all";
  if (access.kind !== "teams") return [];
  if (ticket.assigneeId === access.userId) return "all";
  if ((await loadCollaboratorIds(ticket.id, db)).includes(access.userId)) return "all";
  return [...access.teamIds];
}
