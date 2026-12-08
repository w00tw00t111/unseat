// Who else has a ticket open, and whether they are writing on it.
//
// Each open ticket tab calls beat() every few seconds (and at once when its
// person starts or stops writing). A beat records "I'm here, doing X" and
// answers with everyone else who is here, plus anything new on the ticket
// since the page was loaded, so two agents don't answer the same requester
// at once. Plain HTTP polling on purpose: it works the same on Vercel and in
// a container, with no extra service (Rule 1).
//
// A row counts for 30 seconds after its last beat, by the database clock
// (D307). Presence is not a ticket change: no ticket_events row (Rule 6),
// never in reports, and old rows are simply deleted.

import "server-only";
import { and, desc, eq, gt, inArray, lt, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { assertTicketVisible } from "@/lib/auth/ticket-access";
import { getDb } from "@/lib/db/client";
import { messages, ticketPresence, tickets, users } from "@/lib/db/schema";
import { PRESENCE_STATES } from "@/lib/db/schema/enums";
import { Forbidden, NotFound } from "@/lib/errors";
import type { DbOrTx } from "./messages";
import { parseInput } from "./shared";
import type { BeatResult, NewerActivity, PresencePerson, PresenceState } from "@/lib/tickets/presence-view";
import { userCanSeeTicket } from "./ticket-teams";

export type { BeatResult, NewerActivity, PresencePerson, PresenceState };

/** How long after its last beat a person still counts as here. */
export const PRESENCE_TTL_SECONDS = 30;
/** Rows this old are deleted on the next beat on the same ticket. */
const STALE_ROW_MINUTES = 10;

export const BeatInput = z.object({
  number: z.number().int().positive(),
  state: z.enum(PRESENCE_STATES),
  /** The newest message the page showed when it loaded; null when it had none. */
  seenMessageId: z.string().uuid().nullable(),
});
export const LeaveInput = z.object({ number: z.number().int().positive() });

const fresh = () => gt(ticketPresence.lastSeenAt, sql`now() - make_interval(secs => ${PRESENCE_TTL_SECONDS})`);

/** The ticket, if this actor may see it (NotFound otherwise, like a missing number). */
async function visibleTicket(db: DbOrTx, actor: Actor, number: number) {
  assertCan(actor, "ticket.presence");
  // Only a signed-in person "has a ticket open" (the system may do anything, but has no row here).
  if (actor.type !== "user" || !actor.id) throw new Forbidden("Only people have tickets open");
  const [ticket] = await db
    .select({ id: tickets.id, teamId: tickets.teamId, assigneeId: tickets.assigneeId, confidential: tickets.confidential, requesterId: tickets.requesterId })
    .from(tickets)
    .where(eq(tickets.number, number));
  const missing = `Ticket #${number} not found`;
  if (!ticket) throw new NotFound(missing);
  await assertTicketVisible(actor, ticket, db, missing);
  return ticket;
}

/** Record that this person has the ticket open (and what they're doing), and say who else does. */
export async function beat(actor: Actor, input: z.input<typeof BeatInput>): Promise<BeatResult> {
  const { number, state, seenMessageId } = parseInput(BeatInput, input);
  const db = getDb();
  const ticket = await visibleTicket(db, actor, number);
  const me = actor.id!;

  // state_since restarts when what they're doing changes, or when they come
  // back after their row had lapsed.
  await db
    .insert(ticketPresence)
    .values({ ticketId: ticket.id, userId: me, state })
    .onConflictDoUpdate({
      target: [ticketPresence.ticketId, ticketPresence.userId],
      set: {
        state,
        stateSince: sql`case when ${ticketPresence.state} = excluded.state
          and ${ticketPresence.lastSeenAt} > now() - make_interval(secs => ${PRESENCE_TTL_SECONDS})
          then ${ticketPresence.stateSince} else now() end`,
        lastSeenAt: sql`now()`,
        updatedAt: sql`now()`,
      },
    });
  await db
    .delete(ticketPresence)
    .where(and(eq(ticketPresence.ticketId, ticket.id), lt(ticketPresence.lastSeenAt, sql`now() - make_interval(mins => ${STALE_ROW_MINUTES})`)));

  const rows = await db
    .select({ userId: users.id, name: users.name, email: users.email, role: users.role, state: ticketPresence.state, since: ticketPresence.stateSince })
    .from(ticketPresence)
    .innerJoin(users, eq(users.id, ticketPresence.userId))
    .where(and(eq(ticketPresence.ticketId, ticket.id), ne(ticketPresence.userId, me), fresh(), inArray(users.role, ["agent", "admin"])))
    .orderBy(ticketPresence.stateSince);
  // Someone who has since lost access (moved team, ticket made confidential)
  // is never shown, and never learns about this ticket from here either.
  const others: PresencePerson[] = [];
  for (const row of rows) {
    if (!(await userCanSeeTicket(db, { id: row.userId, role: row.role }, ticket))) continue;
    others.push({ userId: row.userId, name: row.name || row.email, state: row.state, since: row.since.toISOString() });
  }

  const [{ now }] = (await db.execute(sql`select now() as now`)) as unknown as { now: Date | string }[];
  return { now: new Date(now).toISOString(), others, newer: await newerActivity(db, ticket.id, me, seenMessageId) };
}

/**
 * Messages written after the one the page showed, by anyone but this person.
 * Counts what could collide with a reply: the requester writing, a public
 * reply from staff or the AI, and staff notes. Leaves out system mail (the
 * "we got your message" email) and the AI's own notes and drafts.
 */
async function newerActivity(db: DbOrTx, ticketId: string, me: string, seenMessageId: string | null): Promise<NewerActivity | null> {
  const after = seenMessageId
    ? gt(messages.createdAt, sql`(select ${messages.createdAt} from ${messages} where ${messages.id} = ${seenMessageId}::uuid and ${messages.ticketId} = ${ticketId}::uuid)`)
    : sql`true`;
  const counts = or(
    eq(messages.authorType, "requester"),
    and(eq(messages.authorType, "agent"), sql`${messages.authorId} is distinct from ${me}::uuid`),
    and(eq(messages.authorType, "ai"), eq(messages.visibility, "public")),
  );
  const rows = await db
    .select({
      id: messages.id,
      authorType: messages.authorType,
      visibility: messages.visibility,
      fromAddress: messages.fromAddress,
      createdAt: messages.createdAt,
      name: users.name,
      total: sql<number>`count(*) over ()`.mapWith(Number),
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorId))
    .where(and(eq(messages.ticketId, ticketId), after, counts))
    .orderBy(desc(messages.createdAt))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const kind = row.authorType === "requester" ? "requester" : row.visibility === "internal" ? "note" : "reply";
  const authorName = row.authorType === "ai" ? "The AI" : row.name || row.fromAddress || "Someone";
  return { messageId: row.id, authorName, kind, at: row.createdAt.toISOString(), count: row.total };
}

/** They closed the ticket or left the page: stop showing them at once. */
export async function leave(actor: Actor, input: z.input<typeof LeaveInput>): Promise<void> {
  const { number } = parseInput(LeaveInput, input);
  const db = getDb();
  const ticket = await visibleTicket(db, actor, number);
  await db.delete(ticketPresence).where(and(eq(ticketPresence.ticketId, ticket.id), eq(ticketPresence.userId, actor.id!)));
}

/** For the sweep: delete rows nobody has refreshed for a day (tickets nobody reopened). */
export async function pruneStalePresence(db: DbOrTx = getDb()): Promise<{ removed: number }> {
  const gone = await db
    .delete(ticketPresence)
    .where(lt(ticketPresence.lastSeenAt, sql`now() - interval '1 day'`))
    .returning({ ticketId: ticketPresence.ticketId });
  return { removed: gone.length };
}
