// The AI pipeline's side of suggestions (spec 8): find candidates, and write
// merge, link and split suggestions as `actions` rows for a person to approve.
//
// Rule 8: proposing is all the AI may do. It writes an actions row with
// proposed_by "ai" and an action_proposed event (Rule 6), exactly as the
// pipeline already may; it gains no new can() actions. Approving and running
// a suggestion lives in ./suggestions.ts, as the approving user.

import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { Actor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db/client";
import { actions, tickets, users } from "@/lib/db/schema";
import { Forbidden } from "@/lib/errors";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { getSetting } from "@/lib/settings";
import type { RelatedTicketForPrompt } from "@/lib/ai/prompts";
import { pairKey, type PlannedSuggestion } from "@/lib/ai/related";
import type { AcceptedIssue } from "@/lib/ai/split-guard";
import { candidateQuery, organizationDomain, searchQueryText } from "./suggestion-candidates";

/** Only the pipeline (and the system, for tests and repair jobs) proposes here. */
function assertProposer(actor: Actor): void {
  if (actor.type !== "ai" && actor.type !== "system") throw new Forbidden("Only the AI pipeline proposes suggestions");
}

export type SuggestionSettings = { suggestDuplicates: boolean; suggestSplits: boolean; mergeThreshold: number };

export async function getSuggestionSettings(): Promise<SuggestionSettings> {
  return getSetting("aiSuggestions");
}

export type RelatedContext =
  | { skip: string }
  | { ticket: RelatedTicketForPrompt; candidates: RelatedTicketForPrompt[] };

/**
 * The new ticket and its candidates, ready for the prompt. A runbook,
 * confidential or merged ticket is never compared (its content stays out of
 * the model's view of other tickets, and it is never merged).
 */
export async function relatedContext(actor: Actor, input: { ticketId: string }): Promise<RelatedContext> {
  assertProposer(actor);
  const db = getDb();
  const [ticket] = await db
    .select({
      id: tickets.id,
      number: tickets.number,
      subject: tickets.subject,
      summary: tickets.summary,
      createdAt: tickets.createdAt,
      requesterId: tickets.requesterId,
      requesterEmail: users.email,
      teamId: tickets.teamId,
      confidential: tickets.confidential,
      runbookId: tickets.runbookId,
      mergedIntoId: tickets.mergedIntoId,
    })
    .from(tickets)
    .innerJoin(users, eq(users.id, tickets.requesterId))
    .where(eq(tickets.id, input.ticketId))
    .limit(1);
  if (!ticket) return { skip: "Ticket not found" };
  if (ticket.runbookId) return { skip: "Runbook tickets are never merged" };
  if (ticket.confidential) return { skip: "Confidential ticket" };
  if (ticket.mergedIntoId) return { skip: "Already merged" };

  const rows = (await db.execute(
    candidateQuery({
      ticketId: ticket.id,
      ticketNumber: ticket.number,
      requesterId: ticket.requesterId,
      domain: organizationDomain(ticket.requesterEmail),
      teamId: ticket.teamId,
      queryText: searchQueryText(ticket.subject, ticket.summary),
    }),
  )) as unknown as { number: number; subject: string; summary: string | null; created_at: Date | string; same_requester: boolean; first_message: string }[];

  const firstMessage = await firstInboundMessage(ticket.id);
  return {
    ticket: {
      number: ticket.number,
      subject: ticket.subject,
      summary: ticket.summary,
      firstMessage,
      createdAt: ticket.createdAt.toISOString(),
      sameRequester: true,
    },
    candidates: rows.map((r) => ({
      number: r.number,
      subject: r.subject,
      summary: r.summary,
      firstMessage: r.first_message,
      createdAt: new Date(r.created_at).toISOString(),
      sameRequester: r.same_requester,
    })),
  };
}

async function firstInboundMessage(ticketId: string): Promise<string> {
  const rows = (await getDb().execute(sql`
    select left(body_text, 1000) as body from messages
    where ticket_id = ${ticketId}::uuid and direction = 'in' and visibility = 'public'
    order by created_at asc limit 1`)) as unknown as { body: string }[];
  return rows[0]?.body ?? "";
}

/**
 * Writes one actions row per planned suggestion, with an action_proposed
 * event each. A pair that already has a suggestion (a retry) is skipped.
 */
export async function proposeRelated(
  actor: Actor,
  input: { ticketId: string; ticketNumber: number; messageId: string; suggestions: PlannedSuggestion[] },
): Promise<{ actionIds: string[] }> {
  assertProposer(actor);
  const actionIds: string[] = [];
  await getDb().transaction(async (tx) => {
    for (const s of input.suggestions) {
      const key = pairKey(input.ticketNumber, s.otherNumber);
      const [existing] = await tx
        .select({ id: actions.id })
        .from(actions)
        .where(and(eq(actions.ticketId, input.ticketId), sql`${actions.payload}->>'pairKey' = ${key}`))
        .limit(1);
      if (existing) continue;
      const payload =
        s.type === "merge_tickets"
          ? { pairKey: key, otherNumber: s.otherNumber, primaryNumber: s.primaryNumber, secondaryNumbers: s.secondaryNumbers, reason: s.reason, confidence: s.confidence, messageId: input.messageId }
          : { pairKey: key, otherNumber: s.otherNumber, type: s.linkType, relation: s.relation, reason: s.reason, confidence: s.confidence, messageId: input.messageId };
      const [row] = await tx.insert(actions).values({ ticketId: input.ticketId, type: s.type, proposedBy: "ai", payload }).returning({ id: actions.id });
      actionIds.push(row.id);
      await writeTicketEvent(tx, actor, {
        ticketId: input.ticketId,
        type: "action_proposed",
        meta: { actionId: row.id, actionType: s.type, otherNumber: s.otherNumber, confidence: s.confidence },
      });
    }
  });
  return { actionIds };
}

/**
 * One split_ticket suggestion per extra issue in the triggering message.
 * Idempotent per message: a retry that finds suggestions for it writes none.
 */
export async function proposeSplits(
  actor: Actor,
  input: { ticketId: string; messageId: string; issues: AcceptedIssue[] },
): Promise<{ actionIds: string[] }> {
  assertProposer(actor);
  if (input.issues.length === 0) return { actionIds: [] };
  const actionIds: string[] = [];
  await getDb().transaction(async (tx) => {
    // Runbook tickets and tasks are never split, and neither is a
    // confidential or already merged ticket.
    const [ticket] = await tx
      .select({ runbookId: tickets.runbookId, confidential: tickets.confidential, mergedIntoId: tickets.mergedIntoId })
      .from(tickets)
      .where(eq(tickets.id, input.ticketId));
    if (!ticket || ticket.runbookId || ticket.confidential || ticket.mergedIntoId) return;
    const [existing] = await tx
      .select({ id: actions.id })
      .from(actions)
      .where(and(eq(actions.ticketId, input.ticketId), eq(actions.type, "split_ticket"), sql`${actions.payload}->>'messageId' = ${input.messageId}`))
      .limit(1);
    if (existing) return;
    for (const [index, issue] of input.issues.entries()) {
      const [row] = await tx
        .insert(actions)
        .values({
          ticketId: input.ticketId,
          type: "split_ticket",
          proposedBy: "ai",
          payload: { messageId: input.messageId, index, title: issue.title, excerpt: issue.excerpt, category: issue.category, priority: issue.priority },
        })
        .returning({ id: actions.id });
      actionIds.push(row.id);
      await writeTicketEvent(tx, actor, {
        ticketId: input.ticketId,
        type: "action_proposed",
        meta: { actionId: row.id, actionType: "split_ticket", title: issue.title },
      });
    }
  });
  return { actionIds };
}

/**
 * True while an open merge suggestion at or above the admin's threshold
 * exists on this ticket. The answer step then drafts instead of sending, so
 * the AI never answers one person twice about one issue (spec 8.1).
 */
export async function hasStrongDuplicateSuggestion(ticketId: string): Promise<boolean> {
  const { mergeThreshold } = await getSuggestionSettings();
  const [row] = await getDb()
    .select({ id: actions.id })
    .from(actions)
    .where(
      and(
        eq(actions.ticketId, ticketId),
        eq(actions.type, "merge_tickets"),
        eq(actions.status, "proposed"),
        sql`coalesce((${actions.payload}->>'confidence')::numeric, 0) >= ${mergeThreshold}`,
      ),
    )
    .limit(1);
  return Boolean(row);
}
