// Reports service: every number on the Reports page, in saved reports, on
// dashboards and in CSV exports.
//
// The definitions live in lib/reports/metrics.ts; this file is the SQL that
// implements them. All the counting happens inside Postgres (medians with
// percentile_cont, empty days with generate_series), so the app never loads
// thousands of tickets into memory. Plain Postgres only: it runs the same on
// Neon, Docker and Azure (Rule 1).
//
// Every function takes the same filters: a date range plus any field,
// built-in or custom (Rule 7). Custom field keys are checked against the
// field definitions and always passed to SQL as parameters, never pasted in.
//
// Speed: each query reads the tickets table through an index on the
// timestamp its metric is about (resolved_at, first_response_at, the due
// dates, the "created" events), instead of scanning every ticket and then
// throwing most of them away.

import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { teamSubtreeOfUserSql } from "@/lib/auth/ticket-access";
import { getDb, type Db } from "@/lib/db/client";
import { ValidationFailed } from "@/lib/errors";
import { DEFAULT_PRICES } from "@/lib/ai/provider-info";
import { BUILDER_METRICS, isRunbookMetric, type BuilderMetricId, type MetricUnit, type SampleNoun } from "@/lib/reports/catalog";
import { MAX_LINE_SERIES, MAX_POINTS, ReportDefinition, pointCount, resolveRange, type ReportDefinitionInput } from "@/lib/reports/definition";
import { BACKLOG_BUCKETS } from "@/lib/reports/metrics";
import {
  BUILT_IN_GROUPS as GROUPS,
  IS_DONE,
  IS_OPEN,
  OTHER_GROUP,
  agentPublicReply,
  groupSpec,
  groupValue,
  inRange,
  labelFor,
  mergedTicketFilter,
  ticketScope,
  type FieldFilters,
  type GroupSpec,
  type Range,
  type ReportField,
} from "@/lib/reports/sql";
import { getSetting } from "@/lib/settings";
import {
  ReportFiltersInput,
  bucketOf,
  loadFields,
  num,
  numOrNull,
  orgTimeZone,
  prepare,
  ratio,
  runReportQuery,
  scopedFilters,
  type Bucketing,
  type Cell,
  type Keep,
  type Ratio,
  type SimpleRow,
} from "./report-query";
import { runbookRows } from "./reports-runbooks";
import { parseInput } from "./shared";
import { loadTeamNodes } from "./teams";

export { ReportDefinition, type ReportDefinitionInput } from "@/lib/reports/definition";
export type { ReportField } from "@/lib/reports/sql";
export { ReportFiltersInput, type Cell, type Ratio, type ReportFilters } from "./report-query";

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/** Volume: the filters, and optionally whether to count per day or per week. */
export const VolumeInput = z.intersection(ReportFiltersInput, z.object({ interval: z.enum(["day", "week"]).optional() }));

/** The longest range that can be counted per day (longer ones count per week). */
const MAX_DAY_BUCKETS = 400;

/** Built-in fields the breakdown can group by; custom fields are "custom.<key>". */
export const BUILT_IN_GROUPS = GROUPS;

export const BreakdownInput = z.object({
  filters: ReportFiltersInput,
  /** A built-in field, "custom.<key>", or "none" for one row with the totals. */
  groupBy: z.string().min(1).default("none"),
});

// The v1.5 REST/MCP contract from Step 1: one metric, optionally grouped.
export const RunReportInput = z.object({
  metric: z.string().min(1),
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  // Any field, built-in or custom (Rule 7).
  groupBy: z.string().optional(),
  filters: z.record(z.string(), z.unknown()).default({}),
});

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type TimeStat = { median: number | null; p90: number | null; n: number };

export type Overview = {
  created: number;
  /** Tickets merged into another one in range (not counted in created). */
  merged: number;
  /** Tickets split off another one in range (also counted in created). */
  split: number;
  resolved: number;
  /** Seconds. */
  firstResponse: TimeStat;
  /** Seconds. */
  resolution: TimeStat;
  deflection: Ratio;
  reopen: Ratio;
  slaBreaches: number;
  sla: { firstResponse: Ratio; resolution: Ratio };
};

export type VolumePoint = { bucket: string; created: number; resolved: number };
export type Volume = { interval: "day" | "week"; points: VolumePoint[] };

export type BacklogBucket = { key: string; label: string; count: number };

export type WorkloadRow = { assigneeId: string | null; name: string; open: number; resolved: number };

export type AiCostRow = {
  provider: string;
  model: string;
  runs: number;
  inputTokens: number;
  outputTokens: number;
  /** Null when no price is set for this model. */
  costUsd: number | null;
};
export type AiCost = { models: AiCostRow[]; totalUsd: number; unpricedModels: string[] };

export type BreakdownRow = {
  /** The raw value (status, user id, option value...), null for "(none)". */
  group: string | null;
  label: string;
  created: number;
  merged: number;
  split: number;
  open: number;
  resolved: number;
  aiResolved: number;
  /** Seconds. */
  firstResponseMedian: number | null;
  firstResponseP90: number | null;
  /** How many first responses the times are based on. */
  firstResponseN: number;
  /** Seconds. */
  resolutionMedian: number | null;
  resolutionP90: number | null;
  slaBreaches: number;
  slaFirstResponse: Ratio;
  slaResolution: Ratio;
  reopen: Ratio;
};
export type Breakdown = {
  groupBy: string;
  groupLabel: string;
  /** Set when a ticket can count in several rows (departments, tags, multi-select fields). */
  groupNote: string | null;
  rows: BreakdownRow[];
};

export type ReportResult = {
  metric: string;
  rows: { group: string | null; value: number }[];
};


export type RunReportResult = {
  definition: ReportDefinition;
  metric: { id: BuilderMetricId; label: string; unit: MetricUnit; snapshot: boolean; noun: SampleNoun };
  range: { from: string; to: string; fromDay: string; toDay: string; timeZone: string };
  /** The field the report is split by, or null. */
  groupLabel: string | null;
  /** Set when a ticket can count in several groups, so the groups add up to more than the total. */
  groupNote: string | null;
  kind: "single" | "grouped" | "series";
  /** The metric over everything the filters match. */
  total: Cell;
  /** Grouped reports: the top groups (largest first), then "Other". */
  groups: { key: string | null; label: string; value: number | null; n: number }[];
  /** Reports over time: one series per group (one series when not grouped)... */
  series: { key: string | null; label: string }[];
  /** ...and one point per bucket, with a cell per series. */
  points: { bucket: string; cells: Cell[] }[];
  interval: "day" | "week" | "month" | null;
  /** AI cost only: models with no price set, which aren't in the totals. */
  unpricedModels: string[];
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** "IT › Network" labels for the department ids that appear as group values. */
async function teamNames(db: Db, spec: GroupSpec): Promise<Map<string, string>> {
  if (spec.labelling.kind !== "team") return new Map();
  return new Map((await loadTeamNodes(db)).map((t) => [t.id, t.label]));
}

/** Names for the user ids that appear as group values (assignee and agent fields). */
async function userNames(db: Db, spec: GroupSpec, values: (string | null)[]): Promise<Map<string, string>> {
  const ids = [...new Set(values.filter((v): v is string => v !== null && v !== OTHER_GROUP && /^[0-9a-f-]{36}$/i.test(v)))];
  if (spec.labelling.kind !== "user" || ids.length === 0) return new Map();
  const rows = (await db.execute(sql`select id::text as id, name from users where id::text in (${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )})`)) as unknown as { id: string; name: string }[];
  return new Map(rows.map((r) => [r.id, r.name]));
}

// ---------------------------------------------------------------------------
// The shared counting query
// ---------------------------------------------------------------------------

/** Every ticket metric for one group (and, for charts over time, one bucket). */
type AggRow = {
  group: string | null;
  bucket: string | null;
  created: number;
  merged: number;
  split: number;
  open: number;
  resolved: number;
  aiResolved: number;
  frMedian: number | null;
  frP90: number | null;
  frN: number;
  resMedian: number | null;
  resP90: number | null;
  breaches: number;
  frEligible: number;
  frMet: number;
  resEligible: number;
  resMet: number;
  reopenEligible: number;
  reopened: number;
};

/**
 * What the shared query reads. `where` keeps merged tickets unless "Is
 * merged" says otherwise, so SLA breaches and merges that happened on them
 * still count; `counted` decides which tickets every per-ticket metric
 * counts (merged ones are left out by default, lib/reports/metrics.ts).
 */
type AggScope = { where: SQL; counted: SQL };

function aggScope(actor: Actor, f: FieldFilters, fields: ReportField[]): AggScope {
  return { where: scopedFilters(actor, f, fields, "events"), counted: mergedTicketFilter(f) };
}

/**
 * The one query behind the headline numbers, the breakdown and the report
 * builder, so they always agree. Steps:
 *  1. ev: the "created", "resolved", "sla_breached" and "merged_into" events
 *     in range, one row per ticket. A merge that was undone later doesn't count.
 *  2. cand: tickets that can count for any metric: open now, or resolved,
 *     first-responded or due in range, or with an event in range. Each part
 *     is an indexed lookup, so a 30-day report doesn't read a year of tickets.
 *  3. t: those tickets, with the field filters and the per-ticket facts;
 *     "counted" is false for tickets only the event counts include (merged ones).
 *  4. g: each ticket under its group value(s); tags and multi-select values
 *     count a ticket once under each value.
 */
async function aggregate(
  db: Db,
  r: Range,
  scope: AggScope,
  spec: GroupSpec,
  options: { keep?: Keep; bucket?: Bucketing } = {},
): Promise<AggRow[]> {
  const { where, counted } = scope;
  const bucket = options.bucket;
  const rows = await runReportQuery(
    db,
    sql`
    with ev as (
      select e.ticket_id,
        min(e.created_at) filter (where e.type = 'created') as created_ev_at,
        min(e.created_at) filter (where e.type = 'resolved') as first_resolved_at,
        count(*) filter (where e.type = 'sla_breached') as breaches,
        max(e.created_at) filter (where e.type = 'merged_into') as merged_ev_at,
        count(*) filter (where e.type = 'merged_into' and not exists (select 1 from ticket_events u
          where u.ticket_id = e.ticket_id and u.type = 'unmerged' and u.created_at > e.created_at)) as merges
      from ticket_events e
      where e.type in ('created', 'resolved', 'sla_breached', 'merged_into') and ${inRange(r, sql`e.created_at`)}
      group by e.ticket_id
    ),
    cand as (
      select t.id from tickets t where ${IS_OPEN}
      union select t.id from tickets t where ${inRange(r, sql`t.resolved_at`)}
      union select t.id from tickets t where ${inRange(r, sql`t.first_response_at`)}
      union select t.id from tickets t where ${inRange(r, sql`t.first_response_due_at`)}
      union select t.id from tickets t where ${inRange(r, sql`t.resolution_due_at`)}
      union select ev.ticket_id from ev
    ),
    t as (
      select t.*, ev.created_ev_at, ev.first_resolved_at, coalesce(ev.breaches, 0) as breaches,
        ev.merged_ev_at, coalesce(ev.merges, 0) as merges,
        coalesce(${counted}, false) as counted,
        (${IS_OPEN}) as is_open,
        (${IS_DONE} and ${inRange(r, sql`t.resolved_at`)}) as resolved_in_range,
        ${inRange(r, sql`t.first_response_at`)} as responded_in_range,
        -- Reopen rate: resolved in range, then reopened afterwards.
        (ev.first_resolved_at is not null and exists (select 1 from ticket_events o
          where o.ticket_id = t.id and o.type = 'reopened' and o.created_at > ev.first_resolved_at)) as reopened,
        -- SLA compliance (lib/reports/metrics.ts): responded, or the due time has passed.
        (t.first_response_due_at is not null and (t.first_response_at is not null or t.first_response_due_at <= now())
          and ${inRange(r, sql`least(coalesce(t.first_response_at, t.first_response_due_at), t.first_response_due_at)`)}) as fr_eligible,
        (t.first_response_due_at is not null and t.first_response_at is not null and t.first_response_at <= t.first_response_due_at
          and ${inRange(r, sql`least(t.first_response_at, t.first_response_due_at)`)}) as fr_met,
        (t.resolution_due_at is not null and ((${IS_DONE} and t.resolved_at is not null) or t.resolution_due_at <= now())
          and ${inRange(r, sql`least(coalesce(case when ${IS_DONE} then t.resolved_at end, t.resolution_due_at), t.resolution_due_at)`)}) as res_eligible,
        (t.resolution_due_at is not null and ${IS_DONE} and t.resolved_at is not null and t.resolved_at <= t.resolution_due_at
          and ${inRange(r, sql`least(t.resolved_at, t.resolution_due_at)`)}) as res_met
      from cand join tickets t on t.id = cand.id left join ev on ev.ticket_id = t.id
      where ${where}
    ),
    g as (
      select t.*, x.group_value ${bucket ? sql`, ${bucketOf(bucket.ts, bucket)} as bucket` : sql``}
      from t cross join lateral (select distinct ${groupValue(options.keep)} as group_value from ${spec.source}) x
    )
    select g.group_value, ${bucket ? sql`g.bucket` : sql`null::text`} as bucket,
      count(*) filter (where g.counted and g.created_ev_at is not null)::int as created,
      count(*) filter (where g.counted and g.created_ev_at is not null and g.created_via = 'split')::int as split,
      -- Merges and breaches really happened on the merged ticket, so "counted" doesn't apply.
      coalesce(sum(g.merges), 0)::int as merged,
      count(*) filter (where g.counted and g.is_open)::int as open,
      count(*) filter (where g.counted and g.resolved_in_range)::int as resolved,
      count(*) filter (where g.counted and g.resolved_in_range and g.resolved_by = 'ai' and not ${agentPublicReply(sql`g.id`)})::int as ai_resolved,
      percentile_cont(0.5) within group (order by extract(epoch from g.first_response_at - g.created_at)) filter (where g.counted and g.responded_in_range) as fr_median,
      percentile_cont(0.9) within group (order by extract(epoch from g.first_response_at - g.created_at)) filter (where g.counted and g.responded_in_range) as fr_p90,
      count(*) filter (where g.counted and g.responded_in_range)::int as fr_n,
      percentile_cont(0.5) within group (order by extract(epoch from g.resolved_at - g.created_at)) filter (where g.counted and g.resolved_in_range) as res_median,
      percentile_cont(0.9) within group (order by extract(epoch from g.resolved_at - g.created_at)) filter (where g.counted and g.resolved_in_range) as res_p90,
      coalesce(sum(g.breaches), 0)::int as breaches,
      count(*) filter (where g.counted and g.fr_eligible)::int as fr_eligible,
      count(*) filter (where g.counted and g.fr_met)::int as fr_met,
      count(*) filter (where g.counted and g.res_eligible)::int as res_eligible,
      count(*) filter (where g.counted and g.res_met)::int as res_met,
      count(*) filter (where g.counted and g.first_resolved_at is not null)::int as reopen_eligible,
      count(*) filter (where g.counted and g.reopened)::int as reopened
    from g
    group by 1, 2`,
  );

  return rows.map((row) => ({
    group: (row.group_value as string | null) ?? null,
    bucket: (row.bucket as string | null) ?? null,
    created: num(row.created),
    merged: num(row.merged),
    split: num(row.split),
    open: num(row.open),
    resolved: num(row.resolved),
    aiResolved: num(row.ai_resolved),
    frMedian: numOrNull(row.fr_median),
    frP90: numOrNull(row.fr_p90),
    frN: num(row.fr_n),
    resMedian: numOrNull(row.res_median),
    resP90: numOrNull(row.res_p90),
    breaches: num(row.breaches),
    frEligible: num(row.fr_eligible),
    frMet: num(row.fr_met),
    resEligible: num(row.res_eligible),
    resMet: num(row.res_met),
    reopenEligible: num(row.reopen_eligible),
    reopened: num(row.reopened),
  }));
}

/** All zeros: what a report says when no ticket matches at all. */
const emptyAgg = (): AggRow => ({
  group: null,
  bucket: null,
  created: 0,
  merged: 0,
  split: 0,
  open: 0,
  resolved: 0,
  aiResolved: 0,
  frMedian: null,
  frP90: null,
  frN: 0,
  resMedian: null,
  resP90: null,
  breaches: 0,
  frEligible: 0,
  frMet: 0,
  resEligible: 0,
  resMet: 0,
  reopenEligible: 0,
  reopened: 0,
});

/** Nothing in range and nothing open: a group that only adds noise. */
const isEmpty = (a: AggRow) => a.created + a.merged + a.open + a.resolved + a.breaches + a.frEligible + a.resEligible + a.frN + a.reopenEligible === 0;

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

/** The headline numbers: volume, response and resolution times, deflection, reopens, SLA. */
export async function overview(actor: Actor, input: z.input<typeof ReportFiltersInput>): Promise<Overview> {
  const { filters: f, fields, db } = await prepare(actor, input);
  const a = (await aggregate(db, f, aggScope(actor, f, fields), groupSpec("none", fields)))[0] ?? emptyAgg();
  return {
    created: a.created,
    merged: a.merged,
    split: a.split,
    resolved: a.resolved,
    firstResponse: { median: a.frMedian, p90: a.frP90, n: a.frN },
    resolution: { median: a.resMedian, p90: a.resP90, n: a.resolved },
    deflection: ratio(a.aiResolved, a.resolved),
    reopen: ratio(a.reopened, a.reopenEligible),
    slaBreaches: a.breaches,
    sla: { firstResponse: ratio(a.frMet, a.frEligible), resolution: ratio(a.resMet, a.resEligible) },
  };
}

/**
 * Tickets created and resolved per day or per week, empty buckets included,
 * in the organisation's time zone. Without a choice, ranges over 62 days
 * count per week. "day" works up to 400 days; longer ranges count per week,
 * and the result's `interval` says which was used.
 */
export async function volume(actor: Actor, input: z.input<typeof VolumeInput>): Promise<Volume> {
  const { interval: asked } = parseInput(VolumeInput, input);
  const { filters: f, where, db } = await prepare(actor, input);
  const timeZone = await orgTimeZone();
  const days = (Date.parse(f.to) - Date.parse(f.from)) / 86_400_000;
  const interval = asked === "week" || days > MAX_DAY_BUCKETS ? "week" : asked === "day" ? "day" : days > 62 ? "week" : "day";
  const rows = (await db.execute(sql`
    with buckets as (
      select generate_series(date_trunc(${interval}, ${f.from}::timestamptz at time zone ${timeZone}),
                             (${f.to}::timestamptz - interval '1 microsecond') at time zone ${timeZone},
                             ${`1 ${interval}`}::interval) as bucket
    ),
    events as (
      select e.type, date_trunc(${interval}, e.created_at at time zone ${timeZone}) as bucket
      from ticket_events e join tickets t on t.id = e.ticket_id
      where e.type in ('created', 'resolved') and ${inRange(f, sql`e.created_at`)} and ${where}
    )
    select to_char(b.bucket, 'YYYY-MM-DD') as bucket,
      count(*) filter (where ev.type = 'created')::int as created,
      count(*) filter (where ev.type = 'resolved')::int as resolved
    from buckets b left join events ev on ev.bucket = b.bucket
    group by b.bucket order by b.bucket`)) as unknown as { bucket: string; created: number; resolved: number }[];
  return { interval, points: rows.map((r) => ({ bucket: r.bucket, created: num(r.created), resolved: num(r.resolved) })) };
}

/** Open tickets right now, by age. Field filters apply; the date range does not (it's a snapshot). */
export async function backlog(actor: Actor, input: z.input<typeof ReportFiltersInput>): Promise<BacklogBucket[]> {
  const { where, db } = await prepare(actor, input);
  const [row] = (await db.execute(sql`
    select
      count(*) filter (where now() - t.created_at < interval '1 day')::int as lt1,
      count(*) filter (where now() - t.created_at >= interval '1 day' and now() - t.created_at < interval '3 days')::int as d1to3,
      count(*) filter (where now() - t.created_at >= interval '3 days' and now() - t.created_at < interval '7 days')::int as d3to7,
      count(*) filter (where now() - t.created_at >= interval '7 days')::int as gt7
    from tickets t where ${IS_OPEN} and ${where}`)) as unknown as Record<string, unknown>[];
  return BACKLOG_BUCKETS.map((b) => ({ key: b.key, label: b.label, count: num(row[b.key]) }));
}

/** The oldest open ticket right now, under the same field filters (a snapshot, like the backlog), or null if none is open. */
export async function oldestOpen(actor: Actor, input: z.input<typeof ReportFiltersInput>): Promise<{ ticketNumber: number; ageSeconds: number } | null> {
  const { where, db } = await prepare(actor, input);
  const [row] = (await db.execute(sql`
    select t.number, extract(epoch from now() - t.created_at) as age
    from tickets t where ${IS_OPEN} and ${where}
    order by t.created_at, t.number limit 1`)) as unknown as { number: number; age: unknown }[];
  return row ? { ticketNumber: Number(row.number), ageSeconds: num(row.age) } : null;
}

/** Open tickets per assignee now, and tickets resolved in range per assignee. */
export async function workload(actor: Actor, input: z.input<typeof ReportFiltersInput>): Promise<WorkloadRow[]> {
  const { filters: f, where, db } = await prepare(actor, input);
  const rows = (await db.execute(sql`
    with counts as (
      select t.assignee_id,
        count(*) filter (where ${IS_OPEN})::int as open,
        count(*) filter (where ${IS_DONE} and ${inRange(f, sql`t.resolved_at`)})::int as resolved
      from tickets t
      where (${IS_OPEN} or ${inRange(f, sql`t.resolved_at`)}) and ${where}
      group by t.assignee_id
    )
    select u.id::text as assignee_id, u.name, coalesce(c.open, 0) as open, coalesce(c.resolved, 0) as resolved
    from users u left join counts c on c.assignee_id = u.id
    where u.role in ('agent', 'admin')
    union all
    select null, 'Unassigned', c.open, c.resolved from counts c where c.assignee_id is null
    order by open desc, resolved desc, name`)) as unknown as { assignee_id: string | null; name: string; open: number; resolved: number }[];
  return rows.map((r) => ({ assigneeId: r.assignee_id, name: r.name, open: num(r.open), resolved: num(r.resolved) }));
}

/** USD per million tokens, by model: the defaults plus anything set in Settings > AI. */
async function modelPrices(): Promise<Record<string, { input: number; output: number }>> {
  const stored = await getSetting("ai");
  return { ...DEFAULT_PRICES, ...(stored.prices ?? {}) };
}

const priceOf = (price: { input: number; output: number } | undefined, input: number, output: number) =>
  price ? (input * price.input + output * price.output) / 1_000_000 : null;

/** Tokens and cost per model for AI runs in range, priced from Settings > AI. */
export async function aiCost(actor: Actor, input: z.input<typeof ReportFiltersInput>): Promise<AiCost> {
  const { filters: f, fields, db } = await prepare(actor, input);
  // Money spent on a ticket before it was merged was really spent, so merged tickets count.
  const where = scopedFilters(actor, f, fields, "events");
  const rows = (await db.execute(sql`
    select r.provider, r.model, count(*)::int as runs,
      coalesce(sum(r.input_tokens), 0)::bigint as input_tokens, coalesce(sum(r.output_tokens), 0)::bigint as output_tokens
    from ai_runs r join tickets t on t.id = r.ticket_id
    where ${inRange(f, sql`r.created_at`)} and r.input_tokens + r.output_tokens > 0 and ${where}
    group by r.provider, r.model order by r.provider, r.model`)) as unknown as {
    provider: string;
    model: string;
    runs: number;
    input_tokens: string;
    output_tokens: string;
  }[];
  const prices = await modelPrices();
  const models = rows.map((r): AiCostRow => {
    const inputTokens = num(r.input_tokens);
    const outputTokens = num(r.output_tokens);
    return {
      provider: r.provider,
      model: r.model,
      runs: num(r.runs),
      inputTokens,
      outputTokens,
      // Prices are USD per million tokens.
      costUsd: priceOf(prices[r.model], inputTokens, outputTokens),
    };
  });
  return {
    models,
    totalUsd: models.reduce((sum, m) => sum + (m.costUsd ?? 0), 0),
    unpricedModels: models.filter((m) => m.costUsd === null).map((m) => m.model),
  };
}

/**
 * One row per value of any field (Rule 7): created, open, resolved,
 * AI-resolved, times and SLA numbers. Multi-select fields and tags count a
 * ticket once under each of its values.
 */
export async function breakdown(actor: Actor, input: z.input<typeof BreakdownInput>): Promise<Breakdown> {
  assertCan(actor, "reports.read");
  const { filters: f, groupBy } = parseInput(BreakdownInput, input);
  const fields = await loadFields();
  // Grouping by Due needs the time zone to know which month a due time is in.
  const spec = groupSpec(groupBy, fields, groupBy === "due" ? await orgTimeZone() : undefined);
  const db = getDb();
  const rows = (await aggregate(db, f, aggScope(actor, f, fields), spec)).filter((a) => !isEmpty(a));
  const names = await userNames(db, spec, rows.map((r) => r.group));
  const teams = await teamNames(db, spec);
  rows.sort((a, b) => b.created - a.created || (a.group === null ? 1 : b.group === null ? -1 : a.group.localeCompare(b.group)));
  return {
    groupBy,
    groupLabel: spec.label,
    groupNote: spec.note ?? null,
    rows: rows.map((a) => ({
      group: a.group,
      label: labelFor(a.group, spec.labelling, names, teams),
      created: a.created,
      merged: a.merged,
      split: a.split,
      open: a.open,
      resolved: a.resolved,
      aiResolved: a.aiResolved,
      firstResponseMedian: a.frMedian,
      firstResponseP90: a.frP90,
      firstResponseN: a.frN,
      resolutionMedian: a.resMedian,
      resolutionP90: a.resP90,
      slaBreaches: a.breaches,
      slaFirstResponse: ratio(a.frMet, a.frEligible),
      slaResolution: ratio(a.resMet, a.resEligible),
      reopen: ratio(a.reopened, a.reopenEligible),
    })),
  };
}

/** Fields the page can filter and group by: active custom fields (archived ones still work by key). */
export async function listReportFields(actor: Actor): Promise<ReportField[]> {
  assertCan(actor, "reports.read");
  return loadFields();
}

/** Categories in use, for the category filter. */
export async function listReportCategories(actor: Actor): Promise<string[]> {
  assertCan(actor, "reports.read");
  const rows = (await getDb().execute(sql`
    select distinct t.category from tickets t
    where t.category is not null and t.category <> '' and ${ticketScope(actor)}
    order by t.category limit 200`)) as unknown as { category: string }[];
  return rows.map((r) => r.category);
}

/**
 * Departments for the Department filter and the wallboard picker, labelled
 * "IT › Network", parents before children. Admins get every department;
 * an agent gets the departments they're in and everything below them.
 * Archived departments are left out.
 */
export async function listReportTeams(actor: Actor): Promise<{ id: string; label: string }[]> {
  assertCan(actor, "reports.read");
  const db = getDb();
  // Labels come from the whole tree, so a live sub-department of an archived one still reads "Old › New".
  const all = (await loadTeamNodes(db)).filter((t) => !t.archived).map((t) => ({ id: t.id, label: t.label }));
  if (actor.type === "user" && actor.role === "admin") return all;
  if (actor.type !== "user" || !actor.id) return [];
  const mine = new Set(
    ((await db.execute(sql`select id::text as id from ${teamSubtreeOfUserSql(actor.id)} s(id)`)) as unknown as { id: string }[]).map((r) => r.id),
  );
  return all.filter((t) => mine.has(t.id));
}

/** People who can be assignees, for the assignee filter. */
export async function listReportAssignees(actor: Actor): Promise<{ id: string; name: string }[]> {
  assertCan(actor, "reports.read");
  return (await getDb().execute(sql`
    select id::text as id, name from users where role in ('agent', 'admin') order by name`)) as unknown as { id: string; name: string }[];
}

/** The organisation's time zone, which decides where report days start. */
export async function reportTimeZone(actor: Actor): Promise<string> {
  assertCan(actor, "reports.read");
  return orgTimeZone();
}

// ---------------------------------------------------------------------------
// The report builder
// ---------------------------------------------------------------------------

/** A metric's value from the shared counts. */
function cellOf(metric: BuilderMetricId, a: AggRow): Cell {
  switch (metric) {
    case "tickets_created":
      return { value: a.created, n: a.created };
    case "tickets_merged":
      return { value: a.merged, n: a.merged };
    case "tickets_split":
      return { value: a.split, n: a.split };
    case "tickets_resolved":
      return { value: a.resolved, n: a.resolved };
    case "tickets_open":
      return { value: a.open, n: a.open };
    case "ai_resolved":
      return { value: a.aiResolved, n: a.resolved };
    case "ai_resolved_rate":
      return { value: ratio(a.aiResolved, a.resolved).rate, n: a.resolved };
    case "reopen_rate":
      return { value: ratio(a.reopened, a.reopenEligible).rate, n: a.reopenEligible };
    case "first_response_median":
      return { value: a.frMedian, n: a.frN };
    case "first_response_p90":
      return { value: a.frP90, n: a.frN };
    case "resolution_median":
      return { value: a.resMedian, n: a.resolved };
    case "resolution_p90":
      return { value: a.resP90, n: a.resolved };
    case "sla_first_response_compliance":
      return { value: ratio(a.frMet, a.frEligible).rate, n: a.frEligible };
    case "sla_resolution_compliance":
      return { value: ratio(a.resMet, a.resEligible).rate, n: a.resEligible };
    case "sla_breaches":
      return { value: a.breaches, n: a.breaches };
    case "ai_cost":
      throw new Error("AI cost is counted from AI runs, not tickets");
    default:
      // Runbook metrics are counted from runbooks: lib/services/reports-runbooks.ts.
      throw new Error(`${metric} is counted from runbooks, not tickets`);
  }
}

/** The timestamp a metric is "about", which decides its bucket on a chart over time. */
function bucketTimestamp(metric: BuilderMetricId): SQL {
  switch (metric) {
    case "tickets_created":
    case "tickets_split":
      return sql`t.created_ev_at`;
    case "tickets_merged":
      return sql`t.merged_ev_at`;
    case "first_response_median":
    case "first_response_p90":
      return sql`t.first_response_at`;
    case "sla_first_response_compliance":
      return sql`least(coalesce(t.first_response_at, t.first_response_due_at), t.first_response_due_at)`;
    case "sla_resolution_compliance":
      return sql`least(coalesce(case when t.status in ('resolved', 'closed') then t.resolved_at end, t.resolution_due_at), t.resolution_due_at)`;
    case "reopen_rate":
      return sql`t.first_resolved_at`;
    default:
      // Resolved counts, AI-resolved counts and rates, resolution times.
      return sql`t.resolved_at`;
  }
}


/** A steady order for ties: by group value, with "(none)" last. */
const byKey = (a: SimpleRow, b: SimpleRow) => (a.group === null ? 1 : b.group === null ? -1 : a.group.localeCompare(b.group));

/** SLA breach events, counted per group (and bucket). A ticket breached twice counts twice. */
async function breachCounts(db: Db, r: Range, where: SQL, spec: GroupSpec, keep?: Keep, bucket?: Omit<Bucketing, "ts">) {
  const rows = (await runReportQuery(
    db,
    sql`
    select x.group_value, ${bucket ? bucketOf(sql`e.created_at`, bucket) : sql`null::text`} as bucket, count(*)::int as value
    from ticket_events e join tickets t on t.id = e.ticket_id
      cross join lateral (select distinct ${groupValue(keep)} as group_value from ${spec.source}) x
    where e.type = 'sla_breached' and ${inRange(r, sql`e.created_at`)} and ${where}
    group by 1, 2`,
  )) as unknown as { group_value: string | null; bucket: string | null; value: number }[];
  return rows.map((row): SimpleRow => ({ group: row.group_value, bucket: row.bucket, value: num(row.value), n: num(row.value) }));
}

/** AI cost per group (and bucket), priced per model like aiCost(). */
async function costs(db: Db, r: Range, where: SQL, spec: GroupSpec, keep?: Keep, bucket?: Omit<Bucketing, "ts">) {
  const rows = (await runReportQuery(
    db,
    sql`
    select x.group_value, ${bucket ? bucketOf(sql`r.created_at`, bucket) : sql`null::text`} as bucket, r.model,
      count(*)::int as runs, coalesce(sum(r.input_tokens), 0)::bigint as input_tokens, coalesce(sum(r.output_tokens), 0)::bigint as output_tokens
    from ai_runs r join tickets t on t.id = r.ticket_id
      cross join lateral (select distinct ${groupValue(keep)} as group_value from ${spec.source}) x
    where ${inRange(r, sql`r.created_at`)} and r.input_tokens + r.output_tokens > 0 and ${where}
    group by 1, 2, 3`,
  )) as unknown as { group_value: string | null; bucket: string | null; model: string; runs: number; input_tokens: string; output_tokens: string }[];
  const prices = await modelPrices();
  const out = new Map<string, SimpleRow>();
  for (const row of rows) {
    const key = `${row.group_value ?? "\u0000"}|${row.bucket ?? ""}`;
    const acc = out.get(key) ?? { group: row.group_value, bucket: row.bucket, value: 0, n: 0, unpriced: [] };
    const cost = priceOf(prices[row.model], num(row.input_tokens), num(row.output_tokens));
    if (cost === null) acc.unpriced!.push(row.model);
    acc.value = (acc.value ?? 0) + (cost ?? 0);
    acc.n += num(row.runs);
    out.set(key, acc);
  }
  return [...out.values()];
}

/**
 * Runs a report from the builder (or a saved report, a dashboard tile, the
 * v1.5 API): one metric, optionally split by any field and/or over time.
 */
export async function runReport(actor: Actor, input: ReportDefinitionInput): Promise<RunReportResult> {
  assertCan(actor, "reports.read");
  const def = parseInput(ReportDefinition, input);
  const fields = await loadFields();
  const timeZone = await orgTimeZone();
  const range = resolveRange(def.range, timeZone);
  const metric = BUILDER_METRICS[def.metric];
  const spec = groupSpec(def.groupBy, fields, timeZone);
  const noGroup = groupSpec("none", fields);
  const scope = aggScope(actor, def.filters, fields);
  const grouped = def.groupBy !== "none";
  const interval = def.over === "none" ? null : def.over;
  if (interval && pointCount(range.fromDay, range.toDay, interval) > MAX_POINTS) {
    throw new ValidationFailed({ over: `That's more than ${MAX_POINTS} points; pick a longer interval or a shorter range` });
  }
  const db = getDb();

  // One function per kind of source, all answering "metric per group (per bucket)".
  const measure = async (s: GroupSpec, keep?: Keep, withBuckets = false): Promise<SimpleRow[]> => {
    const b = withBuckets && interval ? { unit: interval, timeZone } : undefined;
    if (isRunbookMetric(metric.id)) return runbookRows(db, metric.id, { actor, filters: def.filters, fields, range, timeZone }, s, keep, b);
    if (metric.id === "ai_cost") return costs(db, range, scope.where, s, keep, b);
    // Breaches on a ticket before it was merged really happened, so they keep counting.
    if (metric.id === "sla_breaches" && b) return breachCounts(db, range, scope.where, s, keep, b);
    const rows = await aggregate(db, range, scope, s, { keep, bucket: b ? { ...b, ts: bucketTimestamp(metric.id) } : undefined });
    return rows.filter((a) => !isEmpty(a)).map((a) => ({ group: a.group, bucket: a.bucket, ...cellOf(metric.id, a) }));
  };

  const [totalRow] = await measure(noGroup);
  const total: Cell = totalRow ? { value: totalRow.value, n: totalRow.n } : { value: metric.unit === "count" || metric.unit === "usd" ? 0 : null, n: 0 };
  const unpriced = new Set<string>(totalRow?.unpriced ?? []);

  const result: RunReportResult = {
    definition: def,
    metric: { id: metric.id, label: metric.label, unit: metric.unit, snapshot: metric.snapshot, noun: metric.noun ?? "ticket" },
    range: { ...range, timeZone },
    groupLabel: grouped ? spec.label : null,
    groupNote: grouped ? (spec.note ?? null) : null,
    kind: interval ? "series" : grouped ? "grouped" : "single",
    total,
    groups: [],
    series: [],
    points: [],
    interval,
    unpricedModels: [],
  };

  // Which groups to show: the biggest by sample size, the rest folded into "Other".
  let keep: { values: string[]; includeNull: boolean } | undefined;
  let groupRows: SimpleRow[] = [];
  if (grouped) {
    groupRows = await measure(spec);
    const limit = interval ? Math.min(def.limit, MAX_LINE_SERIES) : def.limit;
    if (groupRows.length > limit) {
      const top = [...groupRows].sort((a, b) => b.n - a.n || (b.value ?? -1) - (a.value ?? -1)).slice(0, limit);
      keep = { values: top.filter((r) => r.group !== null).map((r) => r.group as string), includeNull: top.some((r) => r.group === null) };
      // Run again with the tail folded in SQL, so "Other" has a real median.
      groupRows = await measure(spec, keep);
    }
  }
  const names = await userNames(db, spec, groupRows.map((r) => r.group));
  const teams = await teamNames(db, spec);
  const label = (g: string | null) => labelFor(g, spec.labelling, names, teams);

  if (!interval) {
    if (grouped) {
      const byValue = (a: SimpleRow, b: SimpleRow) =>
        spec.labelling.kind === "month" ? byKey(a, b) : (b.value ?? -Infinity) - (a.value ?? -Infinity) || b.n - a.n || byKey(a, b);
      groupRows.sort((a, b) => (a.group === OTHER_GROUP ? 1 : b.group === OTHER_GROUP ? -1 : byValue(a, b)));
      result.groups = groupRows.map((r) => ({ key: r.group, label: label(r.group), value: r.value, n: r.n }));
    }
  } else {
    // Every bucket in the range, empty ones included.
    const buckets = (await db.execute(sql`
      select to_char(b, 'YYYY-MM-DD') as bucket from generate_series(
        date_trunc(${interval}, ${range.from}::timestamptz at time zone ${timeZone}),
        (${range.to}::timestamptz - interval '1 microsecond') at time zone ${timeZone},
        ${`1 ${interval}`}::interval) b`)) as unknown as { bucket: string }[];
    const rows = await measure(grouped ? spec : noGroup, keep, true);
    const seriesKeys: (string | null)[] = grouped
      ? groupRows
          .slice()
          .sort((a, b) => (a.group === OTHER_GROUP ? 1 : b.group === OTHER_GROUP ? -1 : b.n - a.n || byKey(a, b)))
          .map((r) => r.group)
      : [null];
    result.series = seriesKeys.map((k) => ({ key: k, label: grouped ? label(k) : metric.label }));
    const empty: Cell = { value: metric.unit === "count" || metric.unit === "usd" ? 0 : null, n: 0 };
    const at = new Map(rows.map((r) => [`${r.bucket}|${grouped ? (r.group ?? "\u0000") : ""}`, r]));
    result.points = buckets.map(({ bucket }) => ({
      bucket,
      cells: seriesKeys.map((k) => {
        const hit = at.get(`${bucket}|${grouped ? (k ?? "\u0000") : ""}`);
        return hit ? { value: hit.value, n: hit.n } : empty;
      }),
    }));
    for (const r of rows) for (const m of r.unpriced ?? []) unpriced.add(m);
  }
  result.unpricedModels = [...unpriced].sort();
  return result;
}

// What run() can return, by metric id: the v1.5 contract's original names
// plus everything the report builder offers.
const RUN_METRIC_ALIASES: Record<string, BuilderMetricId> = {
  tickets_created: "tickets_created",
  tickets_open: "tickets_open",
  tickets_resolved: "tickets_resolved",
  ai_resolved: "ai_resolved",
  first_response_median: "first_response_median",
  resolution_median: "resolution_median",
  sla_breaches: "sla_breaches",
};

/**
 * The generic contract (v1.5 REST API and MCP): one metric, optionally
 * grouped by any field. `filters` takes the same keys as ReportFiltersInput.
 */
export async function run(actor: Actor, input: z.input<typeof RunReportInput>): Promise<ReportResult> {
  assertCan(actor, "reports.read");
  const data = parseInput(RunReportInput, input);
  const metricId = RUN_METRIC_ALIASES[data.metric] ?? (data.metric in BUILDER_METRICS ? (data.metric as BuilderMetricId) : undefined);
  if (!metricId || metricId === "ai_cost") {
    throw new ValidationFailed({ metric: `Use one of: ${Object.keys(BUILDER_METRICS).filter((m) => m !== "ai_cost").join(", ")}` });
  }
  const f = parseInput(ReportFiltersInput, { ...(data.filters as object), from: data.from, to: data.to });
  const fields = await loadFields();
  const spec = groupSpec(data.groupBy ?? "none", fields, data.groupBy === "due" ? await orgTimeZone() : undefined);
  if (isRunbookMetric(metricId)) {
    const timeZone = await orgTimeZone();
    const found = await runbookRows(getDb(), metricId, { actor, filters: f, fields, range: f, timeZone }, spec);
    // Ungrouped: always exactly one row, like the ticket metrics.
    const picked = data.groupBy ? found : [found[0] ?? { group: null, value: 0 }];
    return { metric: data.metric, rows: picked.map((r) => ({ group: data.groupBy ? r.group : null, value: r.value ?? 0 })) };
  }
  let rows = await aggregate(getDb(), f, aggScope(actor, f, fields), spec);
  // Ungrouped: always exactly one row (zeros when nothing matches). Grouped: only groups with something in them.
  rows = data.groupBy ? rows.filter((a) => !isEmpty(a)) : [rows[0] ?? emptyAgg()];
  return {
    metric: data.metric,
    rows: rows.map((a) => ({ group: data.groupBy ? a.group : null, value: cellOf(metricId, a).value ?? 0 })),
  };
}
