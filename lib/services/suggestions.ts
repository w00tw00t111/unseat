// AI suggestions on a ticket (spec 8, 10): list them for the banner, and the
// three ways a person answers one: approve (merge or split), link instead,
// or dismiss.
//
// Rule 8: the AI only proposed these (lib/services/suggestions-propose.ts).
// Every decision here is made by a signed-in person, who needs
// actions.approve plus the underlying permission (ticket.merge, ticket.split
// or ticket.link), and the change itself runs as that person. The actions
// row records who decided (approved_by), when (executed_at) and the outcome
// (result), and the ticket gets an action_decided event (Rule 6).

import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan, can } from "@/lib/auth/can";
import { assertTicketVisible, ticketAccessWhere } from "@/lib/auth/ticket-access";
import { getDb } from "@/lib/db/client";
import { actions, ticketEvents, tickets, users } from "@/lib/db/schema";
import { TICKET_PRIORITIES } from "@/lib/db/schema/enums";
import { AppError, Conflict, NotFound, ValidationFailed } from "@/lib/errors";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import type { Tx } from "./messages";
import { parseInput } from "./shared";
import { runAddLink, runMerge, runSplit } from "./suggestion-runners";

const SUGGESTION_TYPES = ["merge_tickets", "link_tickets", "split_ticket"] as const;
type SuggestionType = (typeof SUGGESTION_TYPES)[number];
type Priority = (typeof TICKET_PRIORITIES)[number];

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export type OtherTicketDto = { number: number; subject: string; requesterName: string; createdAt: string };

export type SuggestionDto =
  | {
      kind: "merge";
      actionId: string;
      createdAt: string;
      confidence: number;
      reason: string;
      other: OtherTicketDto;
      primaryNumber: number;
      secondaryNumbers: number[];
    }
  | { kind: "link"; actionId: string; createdAt: string; confidence: number; reason: string; relation: "duplicate" | "related"; other: OtherTicketDto }
  | {
      kind: "split";
      /** The email the requests were found in; one banner per email. */
      messageId: string;
      createdAt: string;
      items: { actionId: string; title: string; excerpt: string; category: string | null; priority: Priority | null }[];
    };

export const SuggestionsInput = z.object({ number: z.number().int().positive() });
export const DecideInput = z.object({ actionId: z.string().uuid() });
export const DismissInput = z.object({ actionIds: z.array(z.string().uuid()).min(1).max(5) });
export const ApproveMergeInput = z.object({
  actionId: z.string().uuid(),
  notifySecondary: z.boolean().default(true),
  notifyPrimary: z.boolean().default(false),
  addRecipients: z.boolean().default(true),
  note: z.string().trim().max(5000).optional(),
  fieldChoices: z.record(z.string(), z.number().int().positive()).optional(),
  noticeText: z.object({ secondary: z.string().max(5000).optional(), primary: z.string().max(5000).optional() }).optional(),
});
export const ApproveSplitInput = z.object({
  number: z.number().int().positive(),
  /** The requests the agent ticked, with the titles they may have edited. */
  selected: z.array(z.object({ actionId: z.string().uuid(), title: z.string().trim().min(1, "Give the new ticket a subject").max(120) })).min(1).max(5),
  /** The ones left unticked: dismissed in the same step. */
  dismissed: z.array(z.string().uuid()).max(5).default([]),
  notifyRequester: z.boolean().default(true),
});

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

type ActionRow = typeof actions.$inferSelect;

/** The ticket by number, if this actor may see it (NotFound otherwise). */
async function visibleTicket(actor: Actor, number: number, db: Tx | ReturnType<typeof getDb> = getDb()) {
  const [ticket] = await db
    .select({
      id: tickets.id,
      number: tickets.number,
      status: tickets.status,
      requesterId: tickets.requesterId,
      teamId: tickets.teamId,
      assigneeId: tickets.assigneeId,
      confidential: tickets.confidential,
      mergedIntoId: tickets.mergedIntoId,
      runbookId: tickets.runbookId,
    })
    .from(tickets)
    .where(eq(tickets.number, number));
  const missing = `Ticket #${number} not found`;
  if (!ticket) throw new NotFound(missing);
  assertCan(actor, "ticket.read", { requesterId: ticket.requesterId });
  await assertTicketVisible(actor, ticket, db, missing);
  return ticket;
}

const num = (v: unknown, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/**
 * Open suggestions for the ticket header, newest first (the banner shows one
 * at a time). Only people who may approve see them, and a merge or link
 * suggestion shows only when the actor may also see the other ticket and it
 * is still open: a stale or hidden one is left out, never half shown.
 */
export async function suggestions(actor: Actor, input: z.input<typeof SuggestionsInput>): Promise<SuggestionDto[]> {
  const { number } = parseInput(SuggestionsInput, input);
  const ticket = await visibleTicket(actor, number);
  if (!can(actor, "actions.approve")) return [];
  if (ticket.status === "closed" || ticket.mergedIntoId || ticket.runbookId) return [];

  const db = getDb();
  const rows = await db
    .select()
    .from(actions)
    .where(and(eq(actions.ticketId, ticket.id), eq(actions.status, "proposed"), inArray(actions.type, [...SUGGESTION_TYPES])))
    .orderBy(desc(actions.createdAt));
  if (rows.length === 0) return [];

  const otherNumbers = [...new Set(rows.filter((r) => r.type !== "split_ticket").map((r) => num(r.payload.otherNumber)))].filter((n) => n > 0);
  const others = new Map<number, OtherTicketDto>();
  if (otherNumbers.length) {
    // The access rule in SQL, so a ticket the actor can't see never loads.
    const found = await db
      .select({ number: tickets.number, subject: tickets.subject, createdAt: tickets.createdAt, requesterName: users.name })
      .from(tickets)
      .innerJoin(users, eq(users.id, tickets.requesterId))
      .where(
        and(
          inArray(tickets.number, otherNumbers),
          sql`${tickets.status} <> 'closed'`,
          sql`${tickets.mergedIntoId} is null`,
          sql`${tickets.runbookId} is null`,
          ticketAccessWhere(actor),
        ),
      );
    for (const t of found) others.set(t.number, { number: t.number, subject: t.subject, requesterName: t.requesterName, createdAt: t.createdAt.toISOString() });
  }

  const out: SuggestionDto[] = [];
  const splits = new Map<string, Extract<SuggestionDto, { kind: "split" }>>();
  for (const row of rows) {
    const p = row.payload;
    if (row.type === "split_ticket") {
      const messageId = str(p.messageId);
      let group = splits.get(messageId);
      if (!group) {
        group = { kind: "split", messageId, createdAt: row.createdAt.toISOString(), items: [] };
        splits.set(messageId, group);
        out.push(group);
      }
      group.items.push({
        actionId: row.id,
        title: str(p.title),
        excerpt: str(p.excerpt),
        category: str(p.category) || null,
        priority: (TICKET_PRIORITIES as readonly string[]).includes(str(p.priority)) ? (p.priority as Priority) : null,
      });
      continue;
    }
    const other = others.get(num(p.otherNumber));
    if (!other) continue;
    const base = { actionId: row.id, createdAt: row.createdAt.toISOString(), confidence: num(p.confidence), reason: str(p.reason), other };
    if (row.type === "merge_tickets") {
      const secondaries = Array.isArray(p.secondaryNumbers) ? p.secondaryNumbers.filter((n): n is number => typeof n === "number") : [];
      out.push({ kind: "merge", ...base, primaryNumber: num(p.primaryNumber), secondaryNumbers: secondaries });
    } else {
      out.push({ kind: "link", ...base, relation: p.relation === "duplicate" ? "duplicate" : "related" });
    }
  }
  // Split items in the order the email raised them.
  for (const group of splits.values()) group.items.reverse();
  return out;
}

// ---------------------------------------------------------------------------
// Deciding
// ---------------------------------------------------------------------------

/** Loads an open suggestion of one of the given types on a ticket the actor may see. */
async function openSuggestion(actor: Actor, actionId: string, types: readonly SuggestionType[]) {
  const db = getDb();
  const [row] = await db.select().from(actions).where(eq(actions.id, actionId));
  if (!row || !(types as readonly string[]).includes(row.type)) throw new NotFound("Suggestion not found");
  const [ticket] = await db.select({ number: tickets.number }).from(tickets).where(eq(tickets.id, row.ticketId));
  if (!ticket) throw new NotFound("Suggestion not found");
  const visible = await visibleTicket(actor, ticket.number);
  if (row.status !== "proposed") throw new Conflict("Someone already decided this suggestion.");
  return { row, ticket: visible };
}

type Decision = "approved" | "dismissed" | "linked_instead";

/**
 * Marks a suggestion decided, inside the caller's transaction. Locks the row
 * so two people can't both decide it. Merge and split call this with the
 * actionId they were given, so the change and its approval commit together.
 */
export async function completeSuggestionInTx(
  tx: Tx,
  actor: Actor,
  input: { actionId: string; decision: Decision; result?: Record<string, unknown> },
): Promise<void> {
  const [row] = await tx.select().from(actions).where(eq(actions.id, input.actionId)).for("update");
  if (!row) throw new NotFound("Suggestion not found");
  if (row.status !== "proposed") throw new Conflict("Someone already decided this suggestion.");
  assertCan(actor, "actions.approve");
  await markDecided(tx, actor, row, input.decision, input.result ?? {});
}

async function markDecided(tx: Tx, actor: Actor, row: ActionRow, decision: Decision, extra: Record<string, unknown>): Promise<void> {
  const otherNumber = typeof row.payload.otherNumber === "number" ? row.payload.otherNumber : undefined;
  const now = new Date();
  await tx
    .update(actions)
    .set({
      status: decision === "approved" ? "executed" : "rejected",
      approvedBy: actor.type === "user" ? actor.id : null,
      executedAt: now,
      // pairKey here is what keeps a dismissed pair from being suggested again.
      result: { decision, by: { type: actor.type, id: actor.id }, ...(row.payload.pairKey ? { pairKey: row.payload.pairKey } : {}), ...extra },
      updatedAt: now,
    })
    .where(eq(actions.id, row.id));
  await writeTicketEvent(tx, actor, {
    ticketId: row.ticketId,
    type: "action_decided",
    meta: { actionId: row.id, actionType: row.type, decision, ...(otherNumber ? { otherNumber } : {}), ...extra },
  });
}

/**
 * Records the decision. Merge and split mark the action executed themselves
 * (they were given the actionId, so it commits with the change); then only
 * the timeline event is added here.
 */
async function finish(actor: Actor, actionId: string, decision: Decision, result: Record<string, unknown>): Promise<void> {
  await getDb().transaction(async (tx) => {
    const [row] = await tx.select().from(actions).where(eq(actions.id, actionId)).for("update");
    if (!row) return;
    if (row.status === "proposed") return markDecided(tx, actor, row, decision, result);
    if (row.status === "executed" && actor.type === "user" && row.approvedBy === actor.id) {
      const otherNumber = typeof row.payload.otherNumber === "number" ? row.payload.otherNumber : undefined;
      await writeTicketEvent(tx, actor, {
        ticketId: row.ticketId,
        type: "action_decided",
        meta: { actionId: row.id, actionType: row.type, decision, ...(otherNumber ? { otherNumber } : {}), ...result },
      });
    }
  });
}

/** A failed run that can't succeed later (the tickets changed) is recorded as failed. */
async function recordFailure(actionId: string, err: unknown): Promise<void> {
  if (!(err instanceof Conflict || err instanceof ValidationFailed)) return;
  await getDb()
    .update(actions)
    .set({ status: "failed", result: { error: (err as AppError).message.slice(0, 300) }, updatedAt: new Date() })
    .where(and(eq(actions.id, actionId), eq(actions.status, "proposed")));
}

/** Dismiss: rejects the suggestions and remembers the pair, so it isn't suggested again. */
export async function dismiss(actor: Actor, input: z.input<typeof DismissInput>): Promise<{ dismissed: number }> {
  const { actionIds } = parseInput(DismissInput, input);
  assertCan(actor, "actions.approve");
  const rows = await Promise.all(actionIds.map((id) => openSuggestion(actor, id, SUGGESTION_TYPES)));
  if (new Set(rows.map((r) => r.row.ticketId)).size > 1) throw new ValidationFailed({ actionIds: "Dismiss suggestions of one ticket at a time" });
  await getDb().transaction(async (tx) => {
    for (const { row } of rows) await completeSuggestionInTx(tx, actor, { actionId: row.id, decision: "dismissed" });
  });
  return { dismissed: rows.length };
}

/**
 * Link instead of merging: adds a "related" link between the two tickets.
 * For a link suggestion this is its approval; for a merge suggestion it
 * declines the merge (and remembers the pair).
 */
export async function linkInstead(actor: Actor, input: z.input<typeof DecideInput>): Promise<{ linked: number }> {
  const { actionId } = parseInput(DecideInput, input);
  assertCan(actor, "actions.approve");
  assertCan(actor, "ticket.link");
  const { row, ticket } = await openSuggestion(actor, actionId, ["merge_tickets", "link_tickets"]);
  const otherNumber = num(row.payload.otherNumber);
  // The link service checks the other ticket's visibility again.
  const link = await runAddLink(actor, { number: ticket.number, otherNumber, type: "related" });
  await finish(actor, actionId, row.type === "link_tickets" ? "approved" : "linked_instead", { linkId: link.id || null, linkType: "related" });
  return { linked: otherNumber };
}

/**
 * Approve a merge suggestion, from the merge preview (which may change the
 * notices, field choices and note). Runs the merge as the approving user.
 */
export async function approveMerge(
  actor: Actor,
  input: z.input<typeof ApproveMergeInput>,
): Promise<{ primaryNumber: number; merged: number[]; groupId: string }> {
  const data = parseInput(ApproveMergeInput, input);
  assertCan(actor, "actions.approve");
  assertCan(actor, "ticket.merge");
  const { row } = await openSuggestion(actor, data.actionId, ["merge_tickets"]);
  const primaryNumber = num(row.payload.primaryNumber);
  const secondaryNumbers = Array.isArray(row.payload.secondaryNumbers) ? row.payload.secondaryNumbers.filter((n): n is number => typeof n === "number") : [];
  if (!primaryNumber || secondaryNumbers.length === 0) throw new Conflict("This suggestion is incomplete. Dismiss it and merge by hand.");
  let result: Awaited<ReturnType<typeof runMerge>>;
  try {
    result = await runMerge(actor, {
      primaryNumber,
      secondaryNumbers,
      notifySecondary: data.notifySecondary,
      notifyPrimary: data.notifyPrimary,
      addRecipients: data.addRecipients,
      note: data.note,
      fieldChoices: data.fieldChoices,
      noticeText: data.noticeText,
      actionId: data.actionId,
    });
  } catch (err) {
    await recordFailure(data.actionId, err);
    throw err;
  }
  await finish(actor, data.actionId, "approved", { primaryNumber: result.primaryNumber, merged: result.merged });
  return result;
}

/**
 * Approve some of an email's split suggestions: each ticked request becomes
 * its own ticket (excerpt mode, so the new ticket quotes the requester),
 * the unticked ones are dismissed. Runs as the approving user.
 */
export async function approveSplit(actor: Actor, input: z.input<typeof ApproveSplitInput>): Promise<{ newNumbers: number[] }> {
  const data = parseInput(ApproveSplitInput, input);
  assertCan(actor, "actions.approve");
  assertCan(actor, "ticket.split");
  const ticket = await visibleTicket(actor, data.number);
  const ids = [...data.selected.map((s) => s.actionId), ...data.dismissed];
  if (new Set(ids).size !== ids.length) throw new ValidationFailed({ selected: "Each request can be split or dismissed, not both" });
  const loaded = await Promise.all(ids.map((id) => openSuggestion(actor, id, ["split_ticket"])));
  if (loaded.some((l) => l.row.ticketId !== ticket.id)) throw new ValidationFailed({ selected: "These suggestions belong to another ticket" });

  const newNumbers: number[] = [];
  for (const choice of data.selected) {
    const row = loaded.find((l) => l.row.id === choice.actionId)!.row;
    try {
      const { newNumber } = await runSplit(actor, {
        number: ticket.number,
        mode: "excerpt",
        excerpt: { messageId: str(row.payload.messageId), text: str(row.payload.excerpt) },
        subject: choice.title,
        // The new request keeps the department, people and priority; its own
        // category is left for triage on the new ticket to fill.
        fields: { team: true, category: false, tags: true, priority: true, assignee: true, custom: [] },
        notifyRequester: data.notifyRequester,
        actionId: row.id,
      });
      newNumbers.push(newNumber);
      await finish(actor, row.id, "approved", { newNumber, title: choice.title });
    } catch (err) {
      await recordFailure(row.id, err);
      throw err;
    }
  }
  if (data.dismissed.length) await dismiss(actor, { actionIds: data.dismissed });
  return { newNumbers };
}


/**
 * The merge preview dialog ran the merge with this suggestion's actionId
 * (merge marked it executed in its own transaction). This adds the
 * action_decided timeline event, once, for the person who approved it.
 */
export async function recordMergeApproved(actor: Actor, input: z.input<typeof DecideInput>): Promise<void> {
  const { actionId } = parseInput(DecideInput, input);
  assertCan(actor, "actions.approve");
  const db = getDb();
  const [row] = await db.select().from(actions).where(eq(actions.id, actionId));
  if (!row || row.type !== "merge_tickets") throw new NotFound("Suggestion not found");
  const [already] = await db
    .select({ id: ticketEvents.id })
    .from(ticketEvents)
    .where(and(eq(ticketEvents.ticketId, row.ticketId), eq(ticketEvents.type, "action_decided"), sql`${ticketEvents.meta}->>'actionId' = ${actionId}`))
    .limit(1);
  if (already) return;
  const result = (row.result ?? {}) as Record<string, unknown>;
  await finish(actor, actionId, "approved", { primaryNumber: result.primaryNumber ?? null });
}
