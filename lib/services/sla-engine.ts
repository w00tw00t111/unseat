// SLA engine: keeps a ticket's SLA columns in step with the ticket.
//
// The tickets and intake services call syncSla inside the same transaction
// as every change, so the SLA can never drift from the ticket. syncSla is
// deterministic: due dates come only from stored times (created, reopened,
// paused spans), never from "now", so calling it twice changes nothing.
//
// What it does, in order:
// 1. Pausing: entering "pending" stops the clocks, leaving it starts them
//    again (sla_paused / sla_resumed, sla_paused_seconds).
// 2. Matching: the first enabled policy whose conditions match the ticket.
// 3. Due dates: first response from creation, resolution from creation or
//    the latest reopen, both in business time minus paused time. A clock
//    that's already met is frozen.
// 4. Met: the first public reply by an agent or the AI meets first response;
//    resolving meets resolution (sla_met).
//
// It never writes warnings or breaches; only the sweep does (Rule 5).

import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Actor } from "@/lib/auth/actor";
import { getDb } from "@/lib/db/client";
import { businessCalendars, slaPolicies, ticketEvents, tickets } from "@/lib/db/schema";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { getSetting } from "@/lib/settings";
import type { Pause } from "@/lib/sla/business-time";
import { OFFICE_HOURS, isValidTimeZone, parseCalendar, workingDayMinutes, type BusinessCalendar } from "@/lib/sla/calendar";
import { computeDueDates, type DueDates, type SlaTargetKind } from "@/lib/sla/clock";
import { DEFAULT_ESCALATIONS, defaultTargets, matchPolicy, parsePolicy, type Priority, type SlaPolicyRule } from "@/lib/sla/policy";
import { fieldsUsed } from "@/lib/workflows/conditions";
import type { DbOrTx, Tx } from "./messages";
import { loadTicketFacts } from "./workflows";

// --- Default policy ---------------------------------------------------------

/**
 * Makes sure the default policy (and a calendar for it) exists, and returns
 * its id. Safe to call from many requests at once: the calendar is created
 * under a transaction-scoped advisory lock, and the policy insert relies on
 * the one-default unique index (on conflict do nothing, then re-read).
 */
export async function ensureDefaultPolicy(db: DbOrTx = getDb()): Promise<string> {
  const existing = await findDefaultPolicyId(db);
  if (existing) return existing;

  const run = async (tx: DbOrTx) => {
    const calendarId = await ensureDefaultCalendar(tx);
    const [calendar] = await tx.select().from(businessCalendars).where(eq(businessCalendars.id, calendarId));
    await tx
      .insert(slaPolicies)
      .values({
        name: "Default",
        position: 0,
        enabled: true,
        isDefault: true,
        conditions: {},
        targets: defaultTargets(workingDayMinutes(parseCalendar(calendar).weeklyHours)),
        calendarId,
        escalations: DEFAULT_ESCALATIONS,
      })
      .onConflictDoNothing();
    const id = await findDefaultPolicyId(tx);
    if (!id) throw new Error("Could not create the default SLA policy");
    return id;
  };
  // Inside a caller's transaction, use it; otherwise open one so the lock holds.
  return "transaction" in db && db !== getDb() ? run(db) : getDb().transaction((tx) => run(tx));
}

async function findDefaultPolicyId(db: DbOrTx): Promise<string | null> {
  const [row] = await db.select({ id: slaPolicies.id }).from(slaPolicies).where(eq(slaPolicies.isDefault, true)).limit(1);
  return row?.id ?? null;
}

/** The first calendar, creating Mon-Fri 08:00-17:00 in the org's time zone if there is none. */
async function ensureDefaultCalendar(tx: DbOrTx): Promise<string> {
  const first = async () =>
    (await tx.select({ id: businessCalendars.id }).from(businessCalendars).orderBy(asc(businessCalendars.createdAt)).limit(1))[0]?.id;
  const found = await first();
  if (found) return found;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('unseat:sla-default-calendar'))`);
  const again = await first();
  if (again) return again;
  const org = await getSetting("org", tx).catch(() => null);
  const timezone = org?.timezone && isValidTimeZone(org.timezone) ? org.timezone : "UTC";
  const [row] = await tx
    .insert(businessCalendars)
    .values({ name: "Business hours", timezone, weeklyHours: OFFICE_HOURS, holidays: [] })
    .returning({ id: businessCalendars.id });
  return row.id;
}

// --- Configuration ------------------------------------------------------------

export type CalendarInfo = { id: string; name: string; calendar: BusinessCalendar; updatedAt: Date };

export type SlaConfig = {
  policies: SlaPolicyRule[];
  calendars: Map<string, CalendarInfo>;
  /** The calendar used when a policy has none (or its calendar is gone). */
  fallbackCalendar: CalendarInfo;
};

export async function loadSlaConfig(db: DbOrTx): Promise<SlaConfig> {
  await ensureDefaultPolicy(db);
  const [policyRows, calendarRows] = await Promise.all([
    db.select().from(slaPolicies),
    db.select().from(businessCalendars).orderBy(asc(businessCalendars.createdAt)),
  ]);
  const calendars = new Map<string, CalendarInfo>();
  for (const row of calendarRows) {
    calendars.set(row.id, { id: row.id, name: row.name, calendar: parseCalendar(row), updatedAt: row.updatedAt });
  }
  const policies = policyRows.map(parsePolicy);
  const defaultPolicy = policies.find((p) => p.isDefault);
  const fallbackCalendar =
    (defaultPolicy?.calendarId && calendars.get(defaultPolicy.calendarId)) || calendars.values().next().value!;
  return { policies, calendars, fallbackCalendar };
}

export function calendarFor(config: SlaConfig, policy: SlaPolicyRule): CalendarInfo {
  return (policy.calendarId && config.calendars.get(policy.calendarId)) || config.fallbackCalendar;
}

type SlaTicketRow = typeof tickets.$inferSelect;

// --- SLA history from events -------------------------------------------------

const SLA_HISTORY_TYPES = ["reopened", "sla_paused", "sla_resumed", "sla_applied", "sla_met", "sla_warning", "sla_breached"] as const;

export type SlaHistory = {
  /** Closed paused spans, oldest first. */
  pauses: Pause[];
  /** Start of an unclosed pause, if one is open. */
  openPauseFrom: Date | null;
  /** When the resolution clock last (re)started: the latest reopen, else creation. */
  resolutionStart: Date;
  lastApplied: Record<string, unknown> | null;
  /** Whether an event of this type exists for this target and cycle. */
  has(type: "sla_met" | "sla_warning" | "sla_breached", target: SlaTargetKind, cycle: string): boolean;
};

/** Identifies one run of a clock: first response has one; resolution restarts on reopen. */
export function cycleKey(target: SlaTargetKind, history: Pick<SlaHistory, "resolutionStart">): string {
  return target === "first_response" ? "first" : history.resolutionStart.toISOString();
}

export async function loadSlaHistory(db: DbOrTx, ticket: Pick<SlaTicketRow, "id" | "createdAt">): Promise<SlaHistory> {
  const rows = await db
    .select({ type: ticketEvents.type, meta: ticketEvents.meta, createdAt: ticketEvents.createdAt })
    .from(ticketEvents)
    .where(and(eq(ticketEvents.ticketId, ticket.id), inArray(ticketEvents.type, [...SLA_HISTORY_TYPES])))
    .orderBy(asc(ticketEvents.createdAt));

  const pauses: Pause[] = [];
  let openPauseFrom: Date | null = null;
  let resolutionStart = ticket.createdAt;
  let lastApplied: Record<string, unknown> | null = null;
  const marks = new Set<string>();
  for (const row of rows) {
    const meta = (row.meta ?? {}) as Record<string, unknown>;
    if (row.type === "sla_paused") openPauseFrom ??= row.createdAt;
    else if (row.type === "sla_resumed" && openPauseFrom) {
      pauses.push({ from: openPauseFrom, to: row.createdAt });
      openPauseFrom = null;
    } else if (row.type === "reopened") resolutionStart = row.createdAt;
    else if (row.type === "sla_applied") lastApplied = meta;
    else if (row.type === "sla_met" || row.type === "sla_warning" || row.type === "sla_breached") {
      marks.add(`${row.type}:${String(meta.target)}:${String(meta.cycle)}`);
    }
  }
  return {
    pauses,
    openPauseFrom,
    resolutionStart,
    lastApplied,
    has: (type, target, cycle) => marks.has(`${type}:${target}:${cycle}`),
  };
}

// --- syncSla -----------------------------------------------------------------

export type SyncSlaOptions = {
  /** Only demo data and tests set this; normally the database clock is used. */
  now?: Date;
};

/** The database's clock, so SLA events sort after the change that caused them. */
async function databaseNow(tx: DbOrTx): Promise<Date> {
  const rows = (await tx.execute(sql`select clock_timestamp() as now`)) as unknown as { now: Date | string }[];
  return new Date(rows[0].now);
}

const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);

/**
 * Bring one ticket's SLA up to date. Call inside the transaction that
 * changed the ticket, after the ticket row and its events are written.
 */
export async function syncSla(tx: Tx, actor: Actor, ticketId: string, options: SyncSlaOptions = {}): Promise<void> {
  // FOR NO KEY UPDATE, not FOR UPDATE: callers have usually inserted events
  // for this ticket already, and FOR UPDATE would wait on any other
  // transaction doing the same (lib/services/ticket-lock.ts explains).
  const [ticket] = await tx.select().from(tickets).where(eq(tickets.id, ticketId)).for("no key update");
  if (!ticket) return;
  // Runbooks stay out of SLA policies, the runbook ticket and its tasks alike,
  // in every state: their targets are the tasks' due dates and the key date,
  // checked by the runbook sweep. A ticket that picked up an SLA before (or
  // joined a runbook later) has it removed, on record.
  if (ticket.runbookId !== null) {
    await clearSla(tx, actor, ticket);
    return;
  }
  const now = options.now ?? (await databaseNow(tx));
  const config = await loadSlaConfig(tx);
  const history = await loadSlaHistory(tx, ticket);
  const patch: Partial<typeof tickets.$inferInsert> = {};
  const events: Parameters<typeof writeTicketEvent>[2][] = [];

  // 1. Pausing. The open pause's start comes from its event when there is
  // one, so the stored spans and sla_paused_seconds always agree.
  const pending = ticket.status === "pending";
  let pauses = history.pauses;
  let resumed = false;
  if (pending && !ticket.slaPausedAt) {
    patch.slaPausedAt = now;
    events.push({ ticketId, type: "sla_paused", meta: { status: ticket.status }, createdAt: now });
  } else if (!pending && ticket.slaPausedAt) {
    const from = history.openPauseFrom ?? ticket.slaPausedAt;
    const seconds = Math.max(0, Math.round((now.getTime() - from.getTime()) / 1000));
    patch.slaPausedAt = null;
    patch.slaPausedSeconds = ticket.slaPausedSeconds + seconds;
    pauses = [...pauses, { from, to: now }];
    resumed = true;
  }

  // 2. Which policy, which targets.
  // The same facts workflows see, read inside this transaction so they include its changes.
  const policy = matchPolicy(config.policies, await loadTicketFacts(ticket.id, tx));
  if (!policy) return; // unreachable: loadSlaConfig guarantees a default
  const calendar = calendarFor(config, policy);
  const target = policy.targets[ticket.priority as Priority];

  // 3. Due dates. A met clock keeps the dates it was measured against
  // (computed once if it never had any, e.g. demo tickets answered at once).
  const firstMet = ticket.firstResponseAt !== null;
  const resolved = ticket.status === "resolved" || ticket.status === "closed";
  const first: DueDates | null = firstMet && ticket.firstResponseDueAt
    ? keep(ticket.firstResponseDueAt, ticket.firstResponseWarnAt)
    : target.firstResponseMinutes
      ? computeDueDates(ticket.createdAt, target.firstResponseMinutes, calendar.calendar, pauses)
      : null;
  const resolution: DueDates | null = resolved && ticket.resolutionDueAt
    ? keep(ticket.resolutionDueAt, ticket.resolutionWarnAt)
    : target.resolutionMinutes
      ? computeDueDates(history.resolutionStart, target.resolutionMinutes, calendar.calendar, pauses)
      : null;
  const resolutionCycle = cycleKey("resolution", history);

  if (ticket.slaPolicyId !== policy.id) patch.slaPolicyId = policy.id;
  setIfChanged(patch, "firstResponseDueAt", ticket.firstResponseDueAt, first?.dueAt ?? null);
  setIfChanged(patch, "firstResponseWarnAt", ticket.firstResponseWarnAt, first?.warnAt ?? null);
  setIfChanged(patch, "resolutionDueAt", ticket.resolutionDueAt, resolution?.dueAt ?? null);
  setIfChanged(patch, "resolutionWarnAt", ticket.resolutionWarnAt, resolution?.warnAt ?? null);

  // A reopen starts a new resolution cycle, the only time a breach clears.
  // A recompute in the same cycle never clears it (no escalation loops).
  if (ticket.resolutionBreached && !history.has("sla_breached", "resolution", resolutionCycle)) {
    patch.resolutionBreached = false;
  }

  // sla_applied when what the dates are based on changes: policy, priority,
  // targets, calendar or a new resolution cycle. Pause shifts are recorded
  // on sla_resumed instead, so the timeline isn't flooded.
  const inputs: AppliedInputs = {
    policyId: policy.id,
    priority: ticket.priority,
    firstResponseMinutes: target.firstResponseMinutes,
    resolutionMinutes: target.resolutionMinutes,
    calendarId: calendar.id,
    calendarVersion: calendar.updatedAt.toISOString(),
    cycle: resolutionCycle,
  };
  const before = (history.lastApplied?.inputs ?? null) as AppliedInputs | null;
  const dueDates = {
    firstResponseDueAt: first?.dueAt.toISOString() ?? null,
    resolutionDueAt: resolution?.dueAt.toISOString() ?? null,
  };
  // Compared key by key: jsonb doesn't keep key order.
  const inputsChanged = !before || (Object.keys(inputs) as (keyof AppliedInputs)[]).some((k) => before[k] !== inputs[k]);
  if (inputsChanged) {
    events.push({
      ticketId,
      type: "sla_applied",
      meta: {
        reason: appliedReason(before, inputs),
        policyId: policy.id,
        policyName: policy.name,
        isDefault: policy.isDefault,
        // Why it matched: the fields its conditions look at (none = default).
        matchedOn: policy.isDefault ? [] : fieldsUsed(policy.conditions),
        priority: ticket.priority,
        calendarName: calendar.name,
        firstResponseMinutes: target.firstResponseMinutes,
        resolutionMinutes: target.resolutionMinutes,
        ...dueDates,
        inputs,
      },
      createdAt: now,
    });
  }
  if (resumed) {
    events.push({
      ticketId,
      type: "sla_resumed",
      meta: { pausedSeconds: patch.slaPausedSeconds! - ticket.slaPausedSeconds, ...dueDates },
      createdAt: now,
    });
  }

  // 4. Met.
  if (firstMet && first && !history.has("sla_met", "first_response", "first")) {
    events.push(metEvent(ticketId, "first_response", "first", ticket.firstResponseAt!, first.dueAt, now));
  }
  if (ticket.status === "resolved" && ticket.resolvedAt && resolution && !history.has("sla_met", "resolution", resolutionCycle)) {
    events.push(metEvent(ticketId, "resolution", resolutionCycle, ticket.resolvedAt, resolution.dueAt, now));
  }

  // Keep updated_at: a recompute isn't an edit, and the inbox sorts and
  // shows "updated 2m ago" by it. (A real edit in this transaction already
  // set it, so keeping the value read above keeps that too.)
  if (Object.keys(patch).length > 0) {
    await tx.update(tickets).set({ ...patch, updatedAt: ticket.updatedAt }).where(eq(tickets.id, ticketId));
  }
  for (const event of events) await writeTicketEvent(tx, actor, event);
}

/**
 * Take every SLA column off a ticket that's exempt (a runbook ticket or
 * task). There's no "SLA removed" event type, so the change is a
 * field_changed on "sla_policy" with the old dates in meta (Rule 6). Does
 * nothing when the ticket has no SLA, so it's safe on every sync.
 */
async function clearSla(tx: Tx, actor: Actor, ticket: typeof tickets.$inferSelect): Promise<void> {
  const hasSla =
    ticket.slaPolicyId !== null ||
    ticket.firstResponseDueAt !== null ||
    ticket.firstResponseWarnAt !== null ||
    ticket.resolutionDueAt !== null ||
    ticket.resolutionWarnAt !== null ||
    ticket.slaPausedAt !== null ||
    ticket.firstResponseBreached ||
    ticket.resolutionBreached;
  if (!hasSla) return;
  await tx
    .update(tickets)
    .set({
      slaPolicyId: null,
      firstResponseDueAt: null,
      firstResponseWarnAt: null,
      resolutionDueAt: null,
      resolutionWarnAt: null,
      slaPausedAt: null,
      firstResponseBreached: false,
      resolutionBreached: false,
      // Not an edit: keep the inbox's "updated" time, as the recompute does.
      updatedAt: ticket.updatedAt,
    })
    .where(eq(tickets.id, ticket.id));
  await writeTicketEvent(tx, actor, {
    ticketId: ticket.id,
    type: "field_changed",
    field: "sla_policy",
    oldValue: ticket.slaPolicyId,
    newValue: null,
    meta: {
      reason: "runbook",
      firstResponseDueAt: ticket.firstResponseDueAt?.toISOString() ?? null,
      resolutionDueAt: ticket.resolutionDueAt?.toISOString() ?? null,
      firstResponseBreached: ticket.firstResponseBreached,
      resolutionBreached: ticket.resolutionBreached,
    },
  });
}

function keep(dueAt: Date | null, warnAt: Date | null): DueDates | null {
  return dueAt ? { dueAt, warnAt: warnAt ?? dueAt } : null;
}

function setIfChanged<K extends "firstResponseDueAt" | "firstResponseWarnAt" | "resolutionDueAt" | "resolutionWarnAt">(
  patch: Partial<typeof tickets.$inferInsert>,
  key: K,
  current: Date | null,
  next: Date | null,
) {
  if (!sameTime(current, next)) patch[key] = next;
}

function metEvent(ticketId: string, target: SlaTargetKind, cycle: string, at: Date, dueAt: Date, now: Date) {
  return {
    ticketId,
    type: "sla_met" as const,
    meta: { target, cycle, met: at.getTime() <= dueAt.getTime(), at: at.toISOString(), dueAt: dueAt.toISOString() },
    createdAt: now,
  };
}

type AppliedInputs = {
  policyId: string;
  priority: string;
  firstResponseMinutes: number | null;
  resolutionMinutes: number | null;
  calendarId: string;
  calendarVersion: string;
  cycle: string;
};

/** A short reason for the timeline: why the dates were (re)computed. */
function appliedReason(before: AppliedInputs | null, after: AppliedInputs): string {
  if (!before) return "created";
  if (before.cycle !== after.cycle) return "reopened";
  if (before.policyId !== after.policyId) return "policy";
  if (before.priority !== after.priority) return "priority";
  if (before.calendarId !== after.calendarId || before.calendarVersion !== after.calendarVersion) return "calendar";
  return "targets";
}
