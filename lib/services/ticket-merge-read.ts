// Read-only merge facts for the ticket page: the "Merged into #100" banner on
// a merged ticket, and the quiet "from #102" label on messages a merge moved.

import "server-only";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { can } from "@/lib/auth/can";
import { getDb } from "@/lib/db/client";
import { actions, messages, ticketMerges, tickets, users } from "@/lib/db/schema";
import { NotFound } from "@/lib/errors";
import { parseInput } from "./shared";
import { assertVisible, notFound, ticketById, ticketsByNumber } from "./ticket-merge-shared";
import { get, list, type TicketDto } from "./tickets";

export const MergeStatusInput = z.object({ number: z.number().int().positive() });

export type MergeStatusDto = {
  /** The ticket this one is merged into. Null when it isn't merged, or when the actor can't see that ticket. */
  mergedInto: { number: number; subject: string } | null;
  merged: boolean;
  mergedAt: string | null;
  mergedBy: string | null;
  /** The actor may unmerge it (they can see both tickets and have the right). */
  canUnmerge: boolean;
};

export async function mergeStatus(actor: Actor, input: z.input<typeof MergeStatusInput>): Promise<MergeStatusDto> {
  const { number } = parseInput(MergeStatusInput, input);
  const db = getDb();
  const [ticket] = await ticketsByNumber(db, [number]);
  if (!ticket) throw notFound(number);
  await assertVisible(db, actor, ticket);
  if (!ticket.mergedIntoId) return { mergedInto: null, merged: false, mergedAt: null, mergedBy: null, canUnmerge: false };

  const primary = await ticketById(db, ticket.mergedIntoId);
  // A primary the actor can't see stays hidden, number and all.
  const seesPrimary = primary
    ? await assertVisible(db, actor, primary).then(
        () => true,
        (err: unknown) => {
          if (err instanceof NotFound) return false;
          throw err;
        },
      )
    : false;
  const [record] = await db
    .select({ actorType: ticketMerges.actorType, actorId: ticketMerges.actorId })
    .from(ticketMerges)
    .where(and(eq(ticketMerges.secondaryId, ticket.id), isNull(ticketMerges.unmergedAt)));
  const [by] = record?.actorType === "user" && record.actorId ? await db.select({ name: users.name }).from(users).where(eq(users.id, record.actorId)) : [];
  return {
    mergedInto: seesPrimary && primary ? { number: primary.number, subject: primary.subject } : null,
    merged: true,
    mergedAt: ticket.mergedAt?.toISOString() ?? null,
    mergedBy: by?.name ?? null,
    canUnmerge: seesPrimary && !!record && can(actor, "ticket.unmerge"),
  };
}

/**
 * Which ticket each moved message came from, for messages now on this
 * ticket: message id -> original ticket number. When a message moved twice
 * (merged into a ticket that was merged again), the first merge names it.
 */
export async function messageOrigins(actor: Actor, input: z.input<typeof MergeStatusInput>): Promise<Record<string, number>> {
  const { number } = parseInput(MergeStatusInput, input);
  const db = getDb();
  const [ticket] = await ticketsByNumber(db, [number]);
  if (!ticket) throw notFound(number);
  await assertVisible(db, actor, ticket);
  const here = (await db.select({ id: messages.id }).from(messages).where(eq(messages.ticketId, ticket.id))).map((m) => m.id);
  if (here.length === 0) return {};
  const rows = await db
    .select({ moved: ticketMerges.movedMessageIds, number: tickets.number })
    .from(ticketMerges)
    .innerJoin(tickets, eq(tickets.id, ticketMerges.secondaryId))
    .where(and(isNull(ticketMerges.unmergedAt), sql`${ticketMerges.movedMessageIds} && array[${sql.join(here.map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[]`))
    .orderBy(asc(ticketMerges.createdAt));
  const onTicket = new Set(here);
  const out: Record<string, number> = {};
  for (const row of rows) {
    for (const id of row.moved) if (onTicket.has(id) && out[id] === undefined) out[id] = row.number;
  }
  return out;
}


export const MergeCandidatesInput = z.object({
  number: z.number().int().positive(),
  /** A number ("#102"), or words from a subject, requester name or email. */
  query: z.string().max(200).optional(),
});

export type MergeCandidateDto = {
  number: number;
  subject: string;
  status: string;
  requesterName: string;
  createdAt: string;
  /** Same requester's open tickets and AI duplicate suggestions, listed first. */
  suggested: boolean;
};

/**
 * Tickets to merge with this one, for the merge dialog's search: suggested
 * ones first (the same requester's open tickets, and tickets an AI
 * suggestion paired with this one), then matches for the query. Only
 * tickets the actor can see, never closed or already merged ones.
 */
export async function mergeCandidates(actor: Actor, input: z.input<typeof MergeCandidatesInput>): Promise<MergeCandidateDto[]> {
  const { number, query } = parseInput(MergeCandidatesInput, input);
  const base = await get(actor, { number });
  const usable = (t: { number: number; status: string; merged: boolean }) => t.number !== number && t.status !== "closed" && !t.merged;
  const toDto = (t: TicketDto, suggested: boolean): MergeCandidateDto => ({
    number: t.number,
    subject: t.subject,
    status: t.status,
    requesterName: t.requester.name,
    createdAt: t.createdAt,
    suggested,
  });

  const sameRequester = (await list(actor, { requesterId: base.requester.id, view: "open", limit: 10 })).items.filter(usable);
  // Numbers from open merge suggestions that mention this ticket.
  const db = getDb();
  const proposals = await db
    .select({ payload: actions.payload })
    .from(actions)
    .innerJoin(tickets, eq(tickets.id, actions.ticketId))
    .where(and(eq(actions.type, "merge_tickets"), eq(actions.status, "proposed"), eq(tickets.number, number)));
  const suggestedNumbers = new Set<number>();
  for (const { payload } of proposals) {
    const p = payload as { primaryNumber?: unknown; secondaryNumbers?: unknown };
    for (const n of [p.primaryNumber, ...(Array.isArray(p.secondaryNumbers) ? p.secondaryNumbers : [])]) {
      if (typeof n === "number" && n !== number) suggestedNumbers.add(n);
    }
  }
  const fromAi = (
    await Promise.all(
      [...suggestedNumbers].map((n) =>
        get(actor, { number: n }).catch((err: unknown) => {
          if (err instanceof NotFound) return null;
          throw err;
        }),
      ),
    )
  ).filter((t): t is NonNullable<typeof t> => t !== null && usable(t));

  const out: MergeCandidateDto[] = [];
  const seen = new Set<number>();
  const push = (t: TicketDto, suggested: boolean) => {
    if (seen.has(t.number)) return;
    seen.add(t.number);
    out.push(toDto(t, suggested));
  };
  for (const t of fromAi) push(t, true);
  for (const t of sameRequester) push(t, true);
  if (query?.trim()) {
    const found = (await list(actor, { search: query.trim().replace(/^#(?=\d)/, ""), limit: 15 })).items.filter(usable);
    for (const t of found) push(t, false);
  }
  return out;
}
