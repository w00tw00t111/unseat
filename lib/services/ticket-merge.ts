// Merge: combine tickets about the same issue into one primary ticket.
//
// A merge moves every message (and its files) from each secondary ticket to
// the primary, so the whole conversation is in one place and a requester
// replying in their old email thread lands on the primary (threading looks
// messages up by Message-ID). The secondaries are closed and point at the
// primary. Nothing is copied and nothing is deleted: a ticket_merges row
// records exactly what moved, so unmerge (ticket-unmerge.ts) can put it back.
//
// One transaction does the lot. Ticket rows are locked sorted by id, so two
// agents merging overlapping sets at once wait for each other instead of
// deadlocking, and the second one sees the first one's result.
//
// Rule 6: every change writes ticket_events. Field changes on the primary go
// through tickets.update (same validation, same events, marked via "merge").
// Rule 8: the AI never merges. It may propose a merge_tickets action; a
// person approves, and this code runs with that person as the actor.

import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { systemActor, type Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb } from "@/lib/db/client";
import { actions, attachments, jobs, messages, ticketCollaborators, ticketLinks, ticketMerges, tickets, users } from "@/lib/db/schema";
import type { MergeFieldChange } from "@/lib/db/schema/merges";
import { normalizeAddress } from "@/lib/email/headers";
import { Conflict, ValidationFailed } from "@/lib/errors";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { formatFieldValue, type FieldDefForSchema } from "@/lib/fields/schema";
import { planMerge, type MergePlan, type PlanRow } from "@/lib/tickets/merge-plan";
import { WORKFLOW_RUN_JOB } from "@/lib/workflows/engine";
import { EMAIL_SEND_JOB, type DbOrTx, type Tx } from "./messages";
import { queueAgentNotification } from "./notifications";
import { addRecipientInTx } from "./recipients";
import { parseInput } from "./shared";
import { syncSla } from "./sla-engine";
import { addLinkInTx } from "./ticket-links";
import {
  assertVisible,
  fieldDefs,
  lockTickets,
  notFound,
  numberList,
  queueNotice,
  recipientsOf,
  threadMessageId,
  ticketById,
  ticketsByNumber,
  type MergeTicket,
} from "./ticket-merge-shared";
import { userCanSeeTicket } from "./ticket-teams";
import { addNote, runPendingWork, update } from "./tickets";

// ---------------------------------------------------------------------------
// Input schemas (they double as the v1.5 REST/MCP contracts)
// ---------------------------------------------------------------------------

const TicketNumber = z.number().int().positive();

/** At most this many tickets merge into one primary at a time (also the time bound on Vercel). */
export const MAX_SECONDARIES = 10;

export const PreviewMergeInput = z.object({
  primaryNumber: TicketNumber,
  secondaryNumbers: z.array(TicketNumber).min(1).max(MAX_SECONDARIES),
});

export const MergeInput = PreviewMergeInput.extend({
  /** Per preview row ("priority", "custom.plan"...): the ticket whose value to keep. Leave a row out for its default. */
  fieldChoices: z.record(z.string(), TicketNumber).optional(),
  /** Internal note on the primary. Left out: the default note. Empty: no note. */
  note: z.string().max(10_000).optional(),
  /** Email each secondary requester that their request is now tracked on the primary. */
  notifySecondary: z.boolean().default(true),
  /** Email the primary's requester too (only sent when the requesters differ). */
  notifyPrimary: z.boolean().default(false),
  /** Add the secondary requesters (and their tickets' extra recipients) to the primary's replies. */
  addRecipients: z.boolean().default(true),
  /** Notice texts. {ticket}, {subject} and {primary} are filled in per email. */
  noticeText: z
    .object({
      secondary: z.string().trim().min(1).max(5000).optional(),
      primary: z.string().trim().min(1).max(5000).optional(),
    })
    .optional(),
  /** The approved merge_tickets suggestion this merge carries out. */
  actionId: z.string().uuid().optional(),
});

export const DEFAULT_SECONDARY_NOTICE = 'Your request {ticket} "{subject}" is now tracked as {primary}. Reply to this email to add anything.';
export const DEFAULT_PRIMARY_NOTICE = "We've combined a related request with yours, so everything about it is in one place. We'll keep you updated here.";

// ---------------------------------------------------------------------------
// Shapes returned to callers
// ---------------------------------------------------------------------------

export type MergeTicketBrief = {
  number: number;
  subject: string;
  status: MergeTicket["status"];
  priority: MergeTicket["priority"];
  requester: { name: string; email: string };
  team: string | null;
  createdAt: string;
  messageCount: number;
  attachmentCount: number;
};

export type MergePreviewRow = {
  field: string;
  label: string;
  /** The ticket whose value is the default, or null when the default is computed (a union, or "open"). */
  defaultNumber: number | null;
  /** Each ticket's value as text, primary first. */
  options: { number: number; display: string }[];
  /** The default result as text. */
  defaultDisplay: string;
  reason: string;
};

export type MergePreviewDto = {
  primary: MergeTicketBrief;
  /** The number the agent picked when it was itself merged (the merge goes to its primary instead). */
  redirectedFrom: number | null;
  /** Oldest first. */
  secondaries: MergeTicketBrief[];
  rows: MergePreviewRow[];
  tags: { added: string[]; dropped: string[] };
  /** Addresses that would join the primary's replies. */
  recipientsToAdd: string[];
  requestersDiffer: boolean;
  /** Things to know before merging; the merge may still go ahead. */
  warnings: string[];
  /** Reasons the merge can't go ahead as chosen. The merge refuses with the same messages. */
  blockers: string[];
  notices: {
    secondary: { template: string; recipients: { address: string; name: string; numbers: number[]; text: string }[] };
    primary: { template: string; address: string };
  };
  defaultNote: string;
  totals: { messages: number; attachments: number };
};

export type MergeResult = {
  primaryNumber: number;
  merged: { number: number; movedMessages: number }[];
  warnings: string[];
  /** Identifies this merge's follow-up work (see runMergeFollowUps). */
  groupId: string;
};

// ---------------------------------------------------------------------------
// Loading and checks
// ---------------------------------------------------------------------------

type MergeSet = { primary: MergeTicket; secondaries: MergeTicket[]; redirectedFrom: number | null };

/**
 * The primary and secondaries, each checked visible to the actor. A primary
 * that was itself merged is swapped for the ticket it points at (merges
 * flatten chains, so that one is never merged). With `tx`, the rows are
 * locked (sorted by id) and re-read, so every check below sees current data.
 */
async function loadMergeSet(db: DbOrTx, actor: Actor, input: z.infer<typeof PreviewMergeInput>, tx: Tx | null): Promise<MergeSet> {
  const numbers = [...new Set(input.secondaryNumbers)];
  if (numbers.includes(input.primaryNumber)) throw new ValidationFailed({ secondaryNumbers: "A ticket can't be merged into itself" });

  const found = await ticketsByNumber(db, [input.primaryNumber, ...numbers]);
  let primary = found.find((t) => t.number === input.primaryNumber);
  if (!primary) throw notFound(input.primaryNumber);
  await assertVisible(db, actor, primary);
  let redirectedFrom: number | null = null;
  if (primary.mergedIntoId) {
    const target = await ticketById(db, primary.mergedIntoId);
    if (!target) throw notFound(input.primaryNumber);
    await assertVisible(db, actor, target);
    redirectedFrom = primary.number;
    primary = target;
  }
  if (numbers.includes(primary.number)) throw new ValidationFailed({ secondaryNumbers: `#${redirectedFrom} is already merged into #${primary.number}` });

  let secondaries = numbers.map((n) => {
    const t = found.find((row) => row.number === n);
    if (!t) throw notFound(n);
    return t;
  });

  if (tx) {
    await lockTickets(tx, [primary.id, ...secondaries.map((t) => t.id)]);
    const fresh = await ticketsByNumber(tx, [primary.number, ...numbers]);
    primary = fresh.find((t) => t.number === primary!.number)!;
    secondaries = numbers.map((n) => fresh.find((t) => t.number === n)!);
    // Someone merged the primary away while we waited for the lock.
    if (primary.mergedIntoId) throw new Conflict(`#${primary.number} was just merged into another ticket. Reload and try again.`);
  }
  for (const t of secondaries) await assertVisible(db, actor, t);
  secondaries.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.number - b.number);
  return { primary, secondaries, redirectedFrom };
}

/** Why this merge can't happen (spec 5.1). Empty when it can. */
async function blockersFor(db: DbOrTx, set: MergeSet): Promise<string[]> {
  const { primary, secondaries } = set;
  const out: string[] = [];
  if (primary.status === "closed") out.push(`#${primary.number} is closed. Merge into a ticket that's still open.`);
  // Runbook tickets and tasks are a fixed structure (dependencies, due dates,
  // evidence); moving their conversation elsewhere would break it.
  for (const t of [primary, ...secondaries]) {
    if (t.runbookId) out.push(`#${t.number} is part of an HR runbook, and runbook tickets can't be merged.`);
  }
  for (const s of secondaries) {
    if (s.mergedIntoId) out.push(`#${s.number} is already merged into another ticket.`);
    else if (s.status === "closed") out.push(`#${s.number} is closed. Closed tickets can't be merged.`);
    // A confidential conversation must not become visible to a whole department.
    if (s.confidential && !primary.confidential) out.push(`#${s.number} is confidential and #${primary.number} isn't, so merging would show it to more people.`);
  }
  // A reply still on its way out would be sent from the wrong ticket.
  const ids = secondaries.map((s) => s.id);
  const sending = (await db.execute(sql`
    select distinct m.ticket_id as "ticketId" from ${jobs} j
    join ${messages} m on m.id::text = j.payload->>'messageId'
    where j.type = ${EMAIL_SEND_JOB} and j.status in ('pending', 'running')
      and m.ticket_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`)) as unknown as { ticketId: string }[];
  for (const row of sending) {
    const s = secondaries.find((t) => t.id === row.ticketId);
    if (s) out.push(`A reply on #${s.number} is still sending. Try again in a moment.`);
  }
  return out;
}

/** Secondary assignees who can see the primary (one of them may take over an unassigned primary). */
async function assigneesWhoSee(db: DbOrTx, primary: MergeTicket, secondaries: MergeTicket[]): Promise<Set<string>> {
  const ids = [...new Set(secondaries.map((s) => s.assigneeId).filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return new Set();
  const people = await db.select({ id: users.id, role: users.role }).from(users).where(inArray(users.id, ids));
  const out = new Set<string>();
  for (const person of people) {
    if (person.role === "requester") continue;
    if (await userCanSeeTicket(db, { id: person.id, role: person.role }, primary)) out.add(person.id);
  }
  return out;
}

/** Messages and files per ticket. */
async function countsFor(db: DbOrTx, ids: string[]): Promise<Map<string, { messages: number; attachments: number }>> {
  const rows = (await db.execute(sql`
    select t.id,
      (select count(*) from ${messages} m where m.ticket_id = t.id)::int as messages,
      (select count(*) from ${attachments} a where a.ticket_id = t.id and a.message_id is not null)::int as attachments
    from ${tickets} t where t.id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`)) as unknown as { id: string; messages: number; attachments: number }[];
  return new Map(rows.map((r) => [r.id, { messages: r.messages, attachments: r.attachments }]));
}

/** Fills in {ticket}, {subject} and {primary} in a notice text. */
export function renderNotice(template: string, values: { numbers: number[]; subjects: string[]; primaryNumber: number }): string {
  return template
    .replaceAll("{ticket}", numberList(values.numbers))
    .replaceAll("{subject}", values.subjects.join('", "'))
    .replaceAll("{primary}", `#${values.primaryNumber}`);
}

/** Distinct secondary requesters to tell, skipping the primary's own requester. */
function secondaryRequesters(set: MergeSet): { address: string; name: string; tickets: MergeTicket[] }[] {
  const primaryAddress = normalizeAddress(set.primary.requesterEmail);
  const byAddress = new Map<string, { address: string; name: string; tickets: MergeTicket[] }>();
  for (const s of set.secondaries) {
    const address = normalizeAddress(s.requesterEmail);
    if (address === primaryAddress) continue;
    const entry = byAddress.get(address) ?? { address, name: s.requesterName, tickets: [] };
    entry.tickets.push(s);
    byAddress.set(address, entry);
  }
  return [...byAddress.values()];
}

/** The plan's changes as { field, old, new } rows (stored for unmerge, and passed to workflows). */
function fieldChangesOf(primary: MergeTicket, plan: MergePlan): MergeFieldChange[] {
  const out: MergeFieldChange[] = [];
  const { patch } = plan;
  if (patch.status !== undefined) out.push({ field: "status", old: primary.status, new: patch.status });
  if (patch.priority !== undefined) out.push({ field: "priority", old: primary.priority, new: patch.priority });
  if (patch.category !== undefined) out.push({ field: "category", old: primary.category, new: patch.category });
  if (patch.assigneeId !== undefined) out.push({ field: "assignee", old: primary.assigneeId, new: patch.assigneeId });
  if (patch.teamId !== undefined) out.push({ field: "team", old: primary.teamId, new: patch.teamId });
  for (const [key, value] of Object.entries(patch.custom ?? {})) {
    out.push({ field: `custom.${key}`, old: primary.custom[key] ?? null, new: value });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

/**
 * Everything the merge dialog shows, without changing anything: the field
 * table with each row's default, counts, warnings, blockers and the default
 * notice texts. merge() checks everything again when it runs.
 */
export async function previewMerge(actor: Actor, input: z.input<typeof PreviewMergeInput>): Promise<MergePreviewDto> {
  const data = parseInput(PreviewMergeInput, input);
  assertCan(actor, "ticket.merge");
  const db = getDb();
  const set = await loadMergeSet(db, actor, data, null);
  const { primary, secondaries } = set;
  const all = [primary, ...secondaries];

  const [blockers, defs, seers, counts, extraRecipients] = await Promise.all([
    blockersFor(db, set),
    fieldDefs(db),
    assigneesWhoSee(db, primary, secondaries),
    countsFor(db, all.map((t) => t.id)),
    recipientsOf(db, all.map((t) => t.id)),
  ]);
  const plan = planMerge({ primary, secondaries, defs, assigneesWhoSeePrimary: seers });
  const names = await peopleNames(db, all, defs);
  const teamNames = new Map(all.map((t) => [t.teamId, t.teamName]));

  const brief = (t: MergeTicket): MergeTicketBrief => ({
    number: t.number,
    subject: t.subject,
    status: t.status,
    priority: t.priority,
    requester: { name: t.requesterName, email: t.requesterEmail },
    team: t.teamName,
    createdAt: t.createdAt.toISOString(),
    messageCount: counts.get(t.id)?.messages ?? 0,
    attachmentCount: counts.get(t.id)?.attachments ?? 0,
  });

  const show = (row: PlanRow, value: unknown) => displayValue(row, value, defs, names, teamNames);
  const rows: MergePreviewRow[] = plan.rows.map((row) => ({
    field: row.field,
    label: row.label,
    defaultNumber: row.defaultNumber,
    options: row.values.map((v) => ({ number: v.number, display: show(row, v.value) })),
    defaultDisplay: show(row, row.value),
    reason: row.reason,
  }));

  const requesters = secondaryRequesters(set);
  const primaryAddress = normalizeAddress(primary.requesterEmail);
  const onPrimary = new Set(extraRecipients.filter((r) => r.ticketId === primary.id).map((r) => r.address));
  const recipientsToAdd = [
    ...new Set([
      ...requesters.map((r) => r.address),
      ...extraRecipients.filter((r) => r.ticketId !== primary.id).map((r) => normalizeAddress(r.address)),
    ]),
  ].filter((a) => a !== primaryAddress && !onPrimary.has(a));

  const warnings: string[] = [];
  if (set.redirectedFrom) warnings.push(`#${set.redirectedFrom} is already merged into #${primary.number}, so the tickets will merge into #${primary.number}.`);
  for (const s of secondaries) {
    if (s.teamId !== primary.teamId) {
      warnings.push(`#${s.number} is in ${s.teamName ?? "no department"}. After the merge its conversation is visible to everyone who can see #${primary.number} (${primary.teamName ?? "no department"}).`);
    }
  }
  if (requesters.length) warnings.push(`Different requesters: ${requesters.map((r) => r.name).join(", ")}. The requester of #${primary.number} stays ${primary.requesterName}.`);
  if (plan.tags.dropped.length) warnings.push(`Tickets have at most 30 tags, so these won't be added: ${plan.tags.dropped.join(", ")}.`);

  const totals = secondaries.reduce(
    (sum, s) => ({ messages: sum.messages + (counts.get(s.id)?.messages ?? 0), attachments: sum.attachments + (counts.get(s.id)?.attachments ?? 0) }),
    { messages: 0, attachments: 0 },
  );

  return {
    primary: brief(primary),
    redirectedFrom: set.redirectedFrom,
    secondaries: secondaries.map(brief),
    rows,
    tags: { added: plan.tags.added, dropped: plan.tags.dropped },
    recipientsToAdd,
    requestersDiffer: requesters.length > 0,
    warnings,
    blockers,
    notices: {
      secondary: {
        template: DEFAULT_SECONDARY_NOTICE,
        recipients: requesters.map((r) => ({
          address: r.address,
          name: r.name,
          numbers: r.tickets.map((t) => t.number),
          text: renderNotice(DEFAULT_SECONDARY_NOTICE, { numbers: r.tickets.map((t) => t.number), subjects: r.tickets.map((t) => t.subject), primaryNumber: primary.number }),
        })),
      },
      primary: { template: DEFAULT_PRIMARY_NOTICE, address: primary.requesterEmail },
    },
    defaultNote: defaultNote(secondaries.map((s) => s.number)),
    totals,
  };
}

function defaultNote(numbers: number[]): string {
  return `Merged ${numberList(numbers)} into this ticket.`;
}

/** Names of the assignees and "agent" custom field values, to show in the field table. */
async function peopleNames(db: DbOrTx, all: MergeTicket[], defs: FieldDefForSchema[]): Promise<Map<string, string>> {
  const agentKeys = defs.filter((d) => d.type === "agent").map((d) => d.key);
  const ids = new Set<string>();
  for (const t of all) {
    if (t.assigneeId) ids.add(t.assigneeId);
    for (const key of agentKeys) if (typeof t.custom[key] === "string") ids.add(t.custom[key] as string);
  }
  if (ids.size === 0) return new Map();
  const rows = await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...ids]));
  return new Map(rows.map((r) => [r.id, r.name]));
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One value of a field-table row as text. Empty values show as "". */
function displayValue(row: PlanRow, value: unknown, defs: FieldDefForSchema[], names: Map<string, string>, teamNames: Map<string | null, string | null>): string {
  if (value === null || value === undefined) return "";
  switch (row.field) {
    case "priority":
    case "status":
      return capitalize(String(value));
    case "assignee":
      return names.get(String(value)) ?? "Someone";
    case "team":
      return teamNames.get(String(value)) ?? "";
    case "category":
      return String(value);
  }
  if (row.kind === "chain") {
    const parts = (row.members ?? [])
      .map((key) => {
        const def = defs.find((d) => d.key === key)!;
        return formatFieldValue(def, (value as Record<string, unknown>)[key]);
      })
      .filter(Boolean);
    return parts.join(" › ");
  }
  const def = defs.find((d) => `custom.${d.key}` === row.field);
  if (!def) return String(value);
  if (def.type === "agent") return names.get(String(value)) ?? "Someone";
  return formatFieldValue(def, value);
}

// ---------------------------------------------------------------------------
// Merge
// ---------------------------------------------------------------------------

/** The approved suggestion this merge carries out, locked so it runs once. */
async function claimAction(tx: Tx, actionId: string) {
  const [action] = await tx.select().from(actions).where(eq(actions.id, actionId)).for("update");
  if (!action || action.type !== "merge_tickets") throw new ValidationFailed({ actionId: "Not a merge suggestion" });
  if (action.status !== "proposed" && action.status !== "approved") throw new Conflict("This suggestion was already handled.");
  return action;
}

/**
 * Merge the secondaries into the primary, in one transaction (spec 5.4).
 * Call runMergeFollowUps(result) after it returns (from after() in a server
 * action) to send the queued emails and refresh the primary's summary.
 */
export async function merge(actor: Actor, input: z.input<typeof MergeInput>): Promise<MergeResult> {
  const data = parseInput(MergeInput, input);
  assertCan(actor, "ticket.merge");
  // Approving a suggestion needs both rights (spec 9).
  if (data.actionId) assertCan(actor, "actions.approve");
  const db = getDb();

  return db.transaction(async (tx) => {
    const set = await loadMergeSet(tx, actor, data, tx);
    const { primary, secondaries } = set;
    assertCan(actor, "ticket.update", { requesterId: primary.requesterId });
    const blockers = await blockersFor(tx, set);
    if (blockers.length) throw new Conflict(blockers.join(" "));
    const action = data.actionId ? await claimAction(tx, data.actionId) : null;

    const defs = await fieldDefs(tx);
    const plan = planMerge({ primary, secondaries, defs, assigneesWhoSeePrimary: await assigneesWhoSee(tx, primary, secondaries), choices: data.fieldChoices });
    if (plan.badChoices.length) {
      throw new ValidationFailed(Object.fromEntries(plan.badChoices.map((field) => [`fieldChoices.${field}`, "Not a row of this merge, or not one of its tickets"])));
    }

    const groupId = randomUUID();
    const via = { via: "merge", groupId };
    const warnings: string[] = set.redirectedFrom ? [`#${set.redirectedFrom} is merged into #${primary.number}, so the tickets were merged into #${primary.number}.`] : [];

    // 1. Fields and tags on the primary, through the normal update path (its
    // validation, its events, a reopen if the status opens again, its SLA sync).
    const fieldChanges = fieldChangesOf(primary, plan);
    const { custom, ...builtIn } = plan.patch;
    const change = { ...builtIn, ...(custom ? { custom } : {}), ...(plan.tags.added.length ? { tags: plan.tags.next } : {}) };
    if (Object.keys(change).length) await update(actor, { number: primary.number, ...change }, tx, { eventMeta: via });
    if (plan.tags.dropped.length) warnings.push(`Not added (30 tags at most): ${plan.tags.dropped.join(", ")}.`);

    // 2. Each secondary: move its messages and files, share its people, close it.
    const records: {
      secondary: MergeTicket;
      mergeId: string;
      movedMessageIds: string[];
      movedAttachmentIds: string[];
      addedRecipients: string[];
      addedCollaborators: string[];
      latestInbound: string | null;
      notices: string[];
    }[] = [];
    for (const s of secondaries) {
      const mergeId = randomUUID();
      // Read before the move: the notice threads under the requester's own last email.
      const latestInbound = await threadMessageId(tx, s.id);

      const moved = await tx.update(messages).set({ ticketId: primary.id }).where(eq(messages.ticketId, s.id)).returning({ id: messages.id });
      const movedMessageIds = moved.map((m) => m.id);
      // Files go with their message (inline images included). Uploads never
      // sent (no message) stay behind; the sweep cleans them up.
      const fileWhere = movedMessageIds.length ? or(eq(attachments.ticketId, s.id), inArray(attachments.messageId, movedMessageIds)) : eq(attachments.ticketId, s.id);
      const files = await tx
        .update(attachments)
        .set({ ticketId: primary.id })
        .where(and(fileWhere, isNotNull(attachments.messageId)))
        .returning({ id: attachments.id });

      // People on the secondary join the primary. No "you were added" email:
      // they were already working this issue.
      const collaborators = await tx.select({ userId: ticketCollaborators.userId }).from(ticketCollaborators).where(eq(ticketCollaborators.ticketId, s.id));
      const added = collaborators.length
        ? await tx
            .insert(ticketCollaborators)
            .values(collaborators.map((c) => ({ ticketId: primary.id, userId: c.userId, addedBy: actor.type === "user" ? actor.id : null })))
            .onConflictDoNothing()
            .returning({ userId: ticketCollaborators.userId })
        : [];

      const addedRecipients: string[] = [];
      if (data.addRecipients) {
        const extra = await recipientsOf(tx, [s.id]);
        const people = [{ address: s.requesterEmail, name: s.requesterName as string | null }, ...extra.map((r) => ({ address: r.address, name: r.name }))];
        for (const person of people) {
          const result = await addRecipientInTx(tx, actor, primary.id, { address: person.address, name: person.name, reason: "merge", meta: { ...via, mergeId, secondaryNumber: s.number } });
          if (result.added) addedRecipients.push(result.address);
        }
      }

      // Close it. The SLA pause stays open while it's merged, so an unmerge
      // counts the merged time as paused (the normal resume adds it up).
      const startPause = s.slaPausedAt === null;
      await tx
        .update(tickets)
        .set({
          status: "closed",
          mergedIntoId: primary.id,
          mergedAt: sql`now()`,
          aiState: s.aiState === "pending" || s.aiState === "running" ? "skipped" : s.aiState,
          ...(startPause ? { slaPausedAt: sql`clock_timestamp()` } : {}),
        })
        .where(eq(tickets.id, s.id));
      if (s.status !== "closed") {
        await writeTicketEvent(tx, actor, { ticketId: s.id, type: "status_changed", field: "status", oldValue: s.status, newValue: "closed", meta: { ...via, mergeId } });
      }
      await writeTicketEvent(tx, actor, { ticketId: s.id, type: "merged_into", newValue: primary.number, meta: { ...via, mergeId, primaryNumber: primary.number } });
      if (startPause) await writeTicketEvent(tx, actor, { ticketId: s.id, type: "sla_paused", meta: { status: "closed", reason: "merged", mergeId } });

      // Flatten: tickets merged into this secondary earlier now point at the
      // primary, so intake never follows more than one hop.
      const flattened = await tx.update(tickets).set({ mergedIntoId: primary.id }).where(eq(tickets.mergedIntoId, s.id)).returning({ id: tickets.id });
      for (const f of flattened) {
        await writeTicketEvent(tx, actor, { ticketId: f.id, type: "field_changed", field: "merged_into", oldValue: s.number, newValue: primary.number, meta: { ...via, mergeId, flattenedFrom: s.number } });
        await tx
          .update(ticketLinks)
          .set({ targetId: primary.id, meta: sql`${ticketLinks.meta} || ${JSON.stringify({ flattenedFrom: s.number })}::jsonb` })
          .where(and(eq(ticketLinks.sourceId, f.id), eq(ticketLinks.targetId, s.id), eq(ticketLinks.type, "merged_into"), sql`${ticketLinks.removedAt} is null`));
      }

      records.push({
        secondary: s,
        mergeId,
        movedMessageIds,
        movedAttachmentIds: files.map((f) => f.id),
        addedRecipients,
        addedCollaborators: added.map((a) => a.userId),
        latestInbound,
        notices: [],
      });
    }

    // 3. Requester notices, stored on the primary and queued (sent after commit).
    if (data.notifySecondary) {
      for (const person of secondaryRequesters(set)) {
        const mine = records.filter((r) => person.tickets.includes(r.secondary));
        const text = renderNotice(data.noticeText?.secondary ?? DEFAULT_SECONDARY_NOTICE, {
          numbers: person.tickets.map((t) => t.number),
          subjects: person.tickets.map((t) => t.subject),
          primaryNumber: primary.number,
        });
        const inReplyTo = mine.map((r) => r.latestInbound).find(Boolean) ?? null;
        // Without an email to thread under, the notice would go out as an
        // ordinary reply, to the primary's requester. Someone we never
        // emailed doesn't know the ticket exists, so they aren't told.
        if (!inReplyTo) {
          warnings.push(`No notice sent to ${person.address}: ${numberList(person.tickets.map((t) => t.number))} was never emailed.`);
          continue;
        }
        const sent = await queueNotice(tx, actor, { ticket: primary, to: { address: person.address, name: person.name }, text, inReplyTo, via: "merge" });
        if ("skipped" in sent) warnings.push(`No notice sent to ${person.address}: ${sent.skipped}.`);
        else for (const r of mine) r.notices.push(sent.messageId);
      }
    }
    const requestersDiffer = secondaryRequesters(set).length > 0;
    if (data.notifyPrimary && requestersDiffer) {
      const text = renderNotice(data.noticeText?.primary ?? DEFAULT_PRIMARY_NOTICE, { numbers: secondaries.map((s) => s.number), subjects: secondaries.map((s) => s.subject), primaryNumber: primary.number });
      const sent = await queueNotice(tx, actor, { ticket: primary, to: { address: primary.requesterEmail, name: primary.requesterName }, text, via: "merge" });
      if ("skipped" in sent) warnings.push(`No notice sent to ${primary.requesterEmail}: ${sent.skipped}.`);
      else records[0].notices.push(sent.messageId);
    }

    // 4. The record that makes unmerge possible, the events and the links.
    const collaboratorNames = await namesOf(tx, records.flatMap((r) => r.addedCollaborators));
    for (const r of records) {
      const s = r.secondary;
      await tx.insert(ticketMerges).values({
        id: r.mergeId,
        primaryId: primary.id,
        secondaryId: s.id,
        actorType: actor.type,
        actorId: actor.id,
        actionId: action?.id ?? null,
        movedMessageIds: r.movedMessageIds,
        movedAttachmentIds: r.movedAttachmentIds,
        addedRecipients: r.addedRecipients,
        addedCollaborators: r.addedCollaborators,
        addedTags: plan.tags.added,
        // Every row of one merge records the same field changes; unmerge only
        // reverts them once no ticket from that merge is still merged.
        fieldChanges,
        secondaryBefore: {
          status: s.status,
          assigneeId: s.assigneeId,
          aiState: s.aiState,
          slaPausedAt: s.slaPausedAt?.toISOString() ?? null,
          slaPausedSeconds: s.slaPausedSeconds,
          firstResponseDueAt: s.firstResponseDueAt?.toISOString() ?? null,
          resolutionDueAt: s.resolutionDueAt?.toISOString() ?? null,
          firstResponseBreached: s.firstResponseBreached,
          resolutionBreached: s.resolutionBreached,
          groupId,
        },
        notificationMessageIds: r.notices,
      });
      await writeTicketEvent(tx, actor, {
        ticketId: primary.id,
        type: "merged",
        newValue: s.number,
        meta: {
          ...via,
          mergeId: r.mergeId,
          secondaryNumber: s.number,
          secondarySubject: s.subject,
          movedMessages: r.movedMessageIds.length,
          movedAttachments: r.movedAttachmentIds.length,
          addedRecipients: r.addedRecipients,
          addedCollaborators: r.addedCollaborators.map((id) => ({ id, name: collaboratorNames.get(id) ?? null })),
        },
      });
      await addLinkInTx(tx, actor, { source: s, target: primary, type: "merged_into", meta: { mergeId: r.mergeId } });
    }

    // 5. The internal note (default text unless the agent cleared it).
    const note = data.note === undefined ? defaultNote(secondaries.map((s) => s.number)) : data.note.trim();
    if (note) await addNote(actor, { number: primary.number, bodyText: note }, tx);

    // 6. Suggestions waiting on the secondaries no longer apply.
    const secondaryIds = secondaries.map((s) => s.id);
    await tx
      .update(actions)
      .set({ status: "rejected", result: { reason: "merged", into: primary.number } })
      .where(and(inArray(actions.ticketId, secondaryIds), eq(actions.status, "proposed"), ...(action ? [ne(actions.id, action.id)] : [])));
    await syncSla(tx, actor, primary.id);

    // 7. Follow-up work, queued in this transaction so it exists only if the
    // merge commits: "ticket.merged" workflows on the primary, and an email
    // to the primary's assignee when someone else merged into their ticket.
    const merged = records.map((r) => ({ number: r.secondary.number, movedMessages: r.movedMessageIds.length }));
    await tx
      .insert(jobs)
      .values({
        type: WORKFLOW_RUN_JOB,
        payload: {
          ticketId: primary.id,
          trigger: "ticket.merged",
          depth: 0,
          eventKey: `merge:${groupId}`,
          changes: Object.fromEntries(fieldChanges.map((c) => [c.field, { from: c.old, to: c.new }])),
          merge: { primaryNumber: primary.number, secondaryNumbers: merged.map((m) => m.number), count: merged.length },
        },
        idempotencyKey: `workflows:merge:${groupId}`,
      })
      .onConflictDoNothing({ target: jobs.idempotencyKey });
    // Only someone who already owned the primary: a new assignee from the
    // merge got the usual "assigned" email from the update above.
    const [now] = await tx.select({ assigneeId: tickets.assigneeId }).from(tickets).where(eq(tickets.id, primary.id));
    if (primary.assigneeId && now?.assigneeId === primary.assigneeId && primary.assigneeId !== actor.id) {
      await queueAgentNotification(tx, {
        userId: primary.assigneeId,
        ticketId: primary.id,
        ticketNumber: primary.number,
        type: "ticket_merged",
        idempotencyKey: `ticket_merged:${groupId}`,
        lines: secondaries.map((s) => `#${s.number} ${s.subject}`),
      });
    }

    if (action) {
      await tx
        .update(actions)
        .set({ status: "executed", approvedBy: actor.type === "user" ? actor.id : null, executedAt: new Date(), result: { primaryNumber: primary.number, merged } })
        .where(eq(actions.id, action.id));
    }

    return { primaryNumber: primary.number, merged, warnings, groupId };
  });
}

async function namesOf(db: DbOrTx, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/**
 * After a merge commits: send its queued emails, run "ticket.merged"
 * workflows, then refresh the primary's AI summary so the header covers the
 * whole thread (triage doesn't rerun). Failures stay queued for the sweep;
 * a summary that can't run now is simply refreshed by the next AI pass.
 */
export async function runMergeFollowUps(result: Pick<MergeResult, "primaryNumber" | "groupId">): Promise<void> {
  await runPendingWork(result.primaryNumber);
  const [primary] = await getDb().select({ id: tickets.id }).from(tickets).where(eq(tickets.number, result.primaryNumber));
  if (!primary) return;
  try {
    // Loaded on demand: the AI pipeline imports the ticket services.
    const { runAiStep } = await import("@/lib/ai/run-step");
    await runAiStep({ ticketId: primary.id, step: "summarize", actor: systemActor(), eventKey: `merge:${result.groupId}` });
  } catch (err) {
    console.error(`merge: summary refresh for #${result.primaryNumber} failed`, err);
  }
}
