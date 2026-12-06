// The one rule for who may see a ticket. Every tickets service call, search,
// view count, attachment, report and notification asks this, so the rule
// can't drift between them:
//
// - admins, and the system, workflows and the AI (which act on one ticket by
//   id; Rule 8 already limits what they may do): every ticket;
// - an agent: tickets in one of their teams or any sub-team of one (a parent
//   team's members see its whole subtree), plus tickets assigned to them or
//   shared with them (collaborators). An agent in no team sees only those;
// - a requester (who never signs in at launch): their own tickets;
// - anything else (wallboard links, and API keys until v1.5 decides): none.
//
// A confidential ticket (an HR runbook and its tasks, say) is narrower still:
// besides admins and the system actors, only its assignee and collaborators
// see it. Department membership no longer counts, and neither does being its
// requester.
//
// It comes in two forms that a test keeps in agreement
// (ticket-access.db.test.ts):
// - ticketAccessWhere(actor): a SQL condition on `tickets`, for lists, counts and search;
// - canSeeTicket(access, ticket): plain JS for one ticket already loaded,
//   with the actor's teams loaded once by loadTicketAccess(actor).
//
// A ticket outside someone's access is "not found", never "forbidden", so its
// existence doesn't leak. Use assertTicketVisible for that.

import { and, eq, sql, type SQL } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { teamMembers, teams, ticketCollaborators, tickets } from "@/lib/db/schema";
import { NotFound } from "@/lib/errors";
import type { Actor } from "./actor";

/** The database, or a transaction inside it. */
type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

/** What an actor may see, worked out once and reused for many tickets. */
export type TicketAccess =
  | { kind: "all" }
  | { kind: "none" }
  | { kind: "requester"; userId: string }
  /** An agent: these teams (their own and every sub-team), plus tickets assigned to or shared with them. */
  | { kind: "teams"; userId: string; teamIds: ReadonlySet<string> };

/** The facts about a ticket the rule needs. */
export type TicketAccessFacts = {
  teamId: string | null;
  /**
   * Confidential: admins, the assignee and collaborators only. Left out, the
   * ticket is treated as confidential (fail closed), so a caller that forgets
   * it can only hide a ticket, never leak one. Always pass it.
   */
  confidential?: boolean;
  assigneeId: string | null;
  requesterId?: string | null;
  collaboratorIds: readonly string[];
};

/**
 * Actors that see every ticket without any team check (admins, system,
 * workflows, the AI). Exported so a query can skip the access filter
 * entirely for them instead of copying this rule.
 */
export function seesAllTickets(actor: Actor): boolean {
  if (actor.type === "system" || actor.type === "workflow" || actor.type === "ai") return true;
  return actor.type === "user" && actor.role === "admin";
}

function isAgent(actor: Actor): actor is Actor & { id: string } {
  return actor.type === "user" && actor.role === "agent" && !!actor.id;
}

/**
 * The teams a user is in, plus every team below them, as SQL returning one
 * team id per row. Walks the tree with a recursive query; UNION (not UNION
 * ALL) means it stops even if the tree were ever broken into a loop.
 * Archived teams count: their closed tickets stay visible to their members.
 */
export function teamSubtreeOfUserSql(userId: string): SQL {
  return sql`(with recursive scope(id) as (
      select ${teamMembers.teamId} from ${teamMembers} where ${teamMembers.userId} = ${userId}::uuid
      union
      select ${teams.id} from ${teams} join scope on ${teams.parentId} = scope.id
    ) select id from scope)`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The same, for given team ids: those teams and everything below them.
 * Anything that isn't a uuid is dropped (it can't be a team), so a stray
 * value never breaks the query.
 */
export function teamSubtreeSql(teamIds: readonly string[]): SQL {
  const ids = teamIds.filter((id) => UUID.test(id));
  if (ids.length === 0) return sql`(select null::uuid where false)`;
  const list = sql.join(
    ids.map((id) => sql`${id.toLowerCase()}::uuid`),
    sql`, `,
  );
  return sql`(with recursive scope(id) as (
      select ${teams.id} from ${teams} where ${teams.id} in (${list})
      union
      select ${teams.id} from ${teams} join scope on ${teams.parentId} = scope.id
    ) select id from scope)`;
}

/**
 * The tickets this actor may see, as a condition on the `tickets` table
 * (unaliased). Self-contained: it looks up the actor's teams inside the query.
 */
export function ticketAccessWhere(actor: Actor): SQL {
  if (seesAllTickets(actor)) return sql`true`;
  if (actor.type === "user" && actor.role === "requester" && actor.id) {
    return sql`(${tickets.requesterId} = ${actor.id}::uuid and not ${tickets.confidential})`;
  }
  if (!isAgent(actor)) return sql`false`;
  return sql`((not ${tickets.confidential} and ${tickets.teamId} in ${teamSubtreeOfUserSql(actor.id)})
    or ${tickets.assigneeId} = ${actor.id}::uuid
    or exists (select 1 from ${ticketCollaborators} where ${ticketCollaborators.ticketId} = ${tickets.id} and ${ticketCollaborators.userId} = ${actor.id}::uuid))`;
}

/** Loads what the actor may see: for an agent, their teams and every sub-team. */
export async function loadTicketAccess(actor: Actor, db: DbOrTx = getDb()): Promise<TicketAccess> {
  if (seesAllTickets(actor)) return { kind: "all" };
  if (actor.type === "user" && actor.role === "requester" && actor.id) return { kind: "requester", userId: actor.id };
  if (!isAgent(actor)) return { kind: "none" };
  const rows = (await db.execute(sql`select id from ${teamSubtreeOfUserSql(actor.id)} as t`)) as unknown as { id: string }[];
  return { kind: "teams", userId: actor.id, teamIds: new Set(rows.map((r) => r.id)) };
}

/** True when the access covers this ticket. Pure: no database. */
export function canSeeTicket(access: TicketAccess, ticket: TicketAccessFacts): boolean {
  switch (access.kind) {
    case "all":
      return true;
    case "none":
      return false;
    case "requester":
      return ticket.confidential === false && ticket.requesterId === access.userId;
    case "teams":
      return (
        (ticket.confidential === false && ticket.teamId !== null && access.teamIds.has(ticket.teamId)) ||
        ticket.assigneeId === access.userId ||
        ticket.collaboratorIds.includes(access.userId)
      );
  }
}

/** The people added to a ticket (collaborators). */
export async function loadCollaboratorIds(ticketId: string, db: DbOrTx = getDb()): Promise<string[]> {
  const rows = await db.select({ userId: ticketCollaborators.userId }).from(ticketCollaborators).where(eq(ticketCollaborators.ticketId, ticketId));
  return rows.map((r: { userId: string }) => r.userId);
}

/**
 * Throws NotFound unless the actor may see this ticket. For services that
 * already loaded the ticket row; collaborators are read only when the team
 * and assignee don't already decide it.
 */
export async function assertTicketVisible(
  actor: Actor,
  ticket: { id: string; teamId: string | null; assigneeId: string | null; confidential?: boolean; requesterId?: string | null },
  db: DbOrTx = getDb(),
  notFoundMessage = "Ticket not found",
): Promise<void> {
  if (seesAllTickets(actor)) return;
  const access = await loadTicketAccess(actor, db);
  // A caller that didn't load the flag gets it read here, rather than guessed.
  let confidential = ticket.confidential;
  if (confidential === undefined) {
    const [row] = await db.select({ confidential: tickets.confidential }).from(tickets).where(eq(tickets.id, ticket.id)).limit(1);
    confidential = row?.confidential ?? true;
  }
  const quick = { ...ticket, confidential, collaboratorIds: [] as string[] };
  if (canSeeTicket(access, quick)) return;
  if (access.kind === "teams") {
    const [shared] = await db
      .select({ userId: ticketCollaborators.userId })
      .from(ticketCollaborators)
      .where(and(eq(ticketCollaborators.ticketId, ticket.id), eq(ticketCollaborators.userId, access.userId)))
      .limit(1);
    if (shared) return;
  }
  throw new NotFound(notFoundMessage);
}
