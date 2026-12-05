// Reports service: every number on the Reports page and in CSV exports.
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

import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb } from "@/lib/db/client";
import { CHANNELS, TICKET_PRIORITIES, TICKET_STATUSES } from "@/lib/db/schema/enums";
import { ValidationFailed } from "@/lib/errors";
import { DEFAULT_PRICES } from "@/lib/ai/provider-info";
import { BACKLOG_BUCKETS, DONE_STATUSES, OPEN_STATUSES } from "@/lib/reports/metrics";
import { getSetting } from "@/lib/settings";
import { parseInput } from "./shared";

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

const MAX_RANGE_DAYS = 731;

const CustomFilterValue = z.union([z.string(), z.array(z.string()).min(1), z.number(), z.boolean()]);

/** Shared by every report: a date range plus any field. */
export const ReportFiltersInput = z
  .object({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
    status: z.array(z.enum(TICKET_STATUSES)).optional(),
    priority: z.array(z.enum(TICKET_PRIORITIES)).optional(),
    category: z.array(z.string().max(100)).optional(),
    /** User ids; "none" means unassigned. */
    assigneeId: z.array(z.union([z.string().uuid(), z.literal("none")])).optional(),
    channel: z.array(z.enum(CHANNELS)).optional(),
    tag: z.string().max(50).optional(),
    /** Any custom field by key. A list means "any of". */
    custom: z.record(z.string(), CustomFilterValue).optional(),
  })
  .refine((f) => Date.parse(f.from) < Date.parse(f.to), { message: "The start date must be before the end date", path: ["from"] })
  .refine((f) => Date.parse(f.to) - Date.parse(f.from) <= MAX_RANGE_DAYS * 86_400_000, {
    message: "Pick a range of two years or less",
    path: ["to"],
  });
export type ReportFilters = z.infer<typeof ReportFiltersInput>;

/** Built-in fields the breakdown can group by; custom fields are "custom.<key>". */
export const BUILT_IN_GROUPS = ["status", "priority", "category", "assignee", "channel", "tag"] as const;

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
export type Ratio = { numerator: number; denominator: number; rate: number | null };

export type Overview = {
  created: number;
  resolved: number;
  /** Seconds. */
  firstResponse: TimeStat;
  /** Seconds. */
  resolution: TimeStat;
  deflection: Ratio;
  reopen: Ratio;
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
  open: number;
  resolved: number;
  aiResolved: number;
  /** Seconds. */
  firstResponseMedian: number | null;
  /** Seconds. */
  resolutionMedian: number | null;
  slaBreaches: number;
  slaFirstResponse: Ratio;
  slaResolution: Ratio;
};
export type Breakdown = { groupBy: string; groupLabel: string; rows: BreakdownRow[] };

export type ReportResult = {
  metric: string;
  rows: { group: string | null; value: number }[];
};

/** A field the page can filter and group by. */
export type ReportField = {
  key: string;
  label: string;
  type: string;
  options: { value: string; label: string }[];
  archived: boolean;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type FieldDef = ReportField;

async function loadFields(): Promise<FieldDef[]> {
  const rows = (await getDb().execute(sql`
    select key, label, type, options, archived_at is not null as archived
    from field_definitions where entity = 'ticket'
    order by archived_at nulls first, position, created_at`)) as unknown as {
    key: string;
    label: string;
    type: string;
    options: { value: string; label: string }[];
    archived: boolean;
  }[];
  return rows.map((r) => ({ ...r, options: r.options ?? [] }));
}

/** A Postgres text[] literal built from parameters (drizzle would spread a JS array). */
function textArray(values: readonly string[]): SQL {
  return sql`array[${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )}]::text[]`;
}

const range = (f: ReportFilters, column: SQL) => sql`${column} >= ${f.from}::timestamptz and ${column} < ${f.to}::timestamptz`;

/**
 * The field filters as one SQL condition on tickets aliased "t". The date
 * range is not part of it: each metric applies the range to its own timestamp
 * (see lib/reports/metrics.ts).
 */
function fieldFilters(f: ReportFilters, fields: FieldDef[]): SQL {
  const parts: SQL[] = [sql`true`];
  if (f.status?.length) parts.push(sql`t.status = any(${textArray(f.status)})`);
  if (f.priority?.length) parts.push(sql`t.priority = any(${textArray(f.priority)})`);
  if (f.category?.length) parts.push(sql`t.category = any(${textArray(f.category)})`);
  if (f.channel?.length) parts.push(sql`t.channel = any(${textArray(f.channel)})`);
  if (f.tag) parts.push(sql`${f.tag.toLowerCase()} = any(t.tags)`);
  if (f.assigneeId?.length) {
    const ids = f.assigneeId.filter((id) => id !== "none");
    const either: SQL[] = [];
    if (ids.length) either.push(sql`t.assignee_id::text = any(${textArray(ids)})`);
    if (f.assigneeId.includes("none")) either.push(sql`t.assignee_id is null`);
    parts.push(sql`(${sql.join(either, sql` or `)})`);
  }
  for (const [key, raw] of Object.entries(f.custom ?? {})) {
    const def = fields.find((d) => d.key === key);
    if (!def) throw new ValidationFailed({ [`custom.${key}`]: "There is no custom field with this key" });
    const values = (Array.isArray(raw) ? raw : [raw]).map(String);
    parts.push(
      def.type === "multiselect"
        ? // Any chosen value matches: the jsonb array contains one of them.
          sql`(jsonb_typeof(t.custom -> ${key}) = 'array' and t.custom -> ${key} ?| ${textArray(values)})`
        : sql`(t.custom ->> ${key}) = any(${textArray(values)})`,
    );
  }
  return sql.join(parts, sql` and `);
}

/** Tickets matching the field filters, as a reusable "from" source. */
const filteredTickets = (where: SQL) => sql`(select * from tickets t where ${where})`;

const ratio = (numerator: number, denominator: number): Ratio => ({
  numerator,
  denominator,
  rate: denominator > 0 ? numerator / denominator : null,
});

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

// A public reply written by a person (not the AI) on ticket t.
const AGENT_PUBLIC_REPLY = sql`exists (
  select 1 from messages m
  where m.ticket_id = t.id and m.direction = 'out' and m.visibility = 'public' and m.author_type = 'agent')`;

const IS_DONE = sql`t.status = any(${textArray(DONE_STATUSES)})`;
const IS_OPEN = sql`t.status = any(${textArray(OPEN_STATUSES)})`;

async function prepare(actor: Actor, input: unknown) {
  assertCan(actor, "reports.read");
  const filters = parseInput(ReportFiltersInput, input);
  const fields = await loadFields();
  return { filters, fields, where: fieldFilters(filters, fields), db: getDb() };
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

/** The headline numbers: volume, response and resolution times, deflection, reopens, SLA. */
export async function overview(actor: Actor, input: z.input<typeof ReportFiltersInput>): Promise<Overview> {
  const { filters: f, where, db } = await prepare(actor, input);
  const [row] = (await db.execute(sql`
    with t as ${filteredTickets(where)}
    select
      (select count(*)::int from ticket_events e join t on t.id = e.ticket_id
        where e.type = 'created' and ${range(f, sql`e.created_at`)}) as created,

      (select count(*)::int from t where ${IS_DONE} and ${range(f, sql`t.resolved_at`)}) as resolved,

      (select count(*)::int from t where ${IS_DONE} and ${range(f, sql`t.resolved_at`)}
        and t.resolved_by = 'ai' and not ${AGENT_PUBLIC_REPLY}) as ai_resolved,

      (select percentile_cont(0.5) within group (order by extract(epoch from t.first_response_at - t.created_at))
        from t where ${range(f, sql`t.first_response_at`)}) as fr_median,
      (select percentile_cont(0.9) within group (order by extract(epoch from t.first_response_at - t.created_at))
        from t where ${range(f, sql`t.first_response_at`)}) as fr_p90,
      (select count(*)::int from t where ${range(f, sql`t.first_response_at`)}) as fr_n,

      (select percentile_cont(0.5) within group (order by extract(epoch from t.resolved_at - t.created_at))
        from t where ${IS_DONE} and ${range(f, sql`t.resolved_at`)}) as res_median,
      (select percentile_cont(0.9) within group (order by extract(epoch from t.resolved_at - t.created_at))
        from t where ${IS_DONE} and ${range(f, sql`t.resolved_at`)}) as res_p90,

      -- Reopen rate: tickets resolved in range, and how many of them were reopened afterwards.
      (select count(*)::int from (
        select e.ticket_id from ticket_events e join t on t.id = e.ticket_id
        where e.type = 'resolved' and ${range(f, sql`e.created_at`)} group by e.ticket_id) r) as resolved_events,
      (select count(*)::int from (
        select e.ticket_id, min(e.created_at) as first_resolved from ticket_events e join t on t.id = e.ticket_id
        where e.type = 'resolved' and ${range(f, sql`e.created_at`)} group by e.ticket_id) r
        where exists (select 1 from ticket_events o where o.ticket_id = r.ticket_id and o.type = 'reopened'
          and o.created_at > r.first_resolved)) as reopened,

      -- SLA compliance (lib/reports/metrics.ts): responded, or the due time has passed.
      (select count(*)::int from t where t.first_response_due_at is not null
        and (t.first_response_at is not null or t.first_response_due_at <= now())
        and ${range(f, sql`least(coalesce(t.first_response_at, t.first_response_due_at), t.first_response_due_at)`)}) as fr_sla_eligible,
      (select count(*)::int from t where t.first_response_due_at is not null
        and t.first_response_at is not null and t.first_response_at <= t.first_response_due_at
        and ${range(f, sql`least(t.first_response_at, t.first_response_due_at)`)}) as fr_sla_met,
      (select count(*)::int from t where t.resolution_due_at is not null
        and ((${IS_DONE} and t.resolved_at is not null) or t.resolution_due_at <= now())
        and ${range(f, sql`least(coalesce(case when ${IS_DONE} then t.resolved_at end, t.resolution_due_at), t.resolution_due_at)`)}) as res_sla_eligible,
      (select count(*)::int from t where t.resolution_due_at is not null
        and ${IS_DONE} and t.resolved_at is not null and t.resolved_at <= t.resolution_due_at
        and ${range(f, sql`least(t.resolved_at, t.resolution_due_at)`)}) as res_sla_met
  `)) as unknown as Record<string, unknown>[];

  return {
    created: num(row.created),
    resolved: num(row.resolved),
    firstResponse: { median: numOrNull(row.fr_median), p90: numOrNull(row.fr_p90), n: num(row.fr_n) },
    resolution: { median: numOrNull(row.res_median), p90: numOrNull(row.res_p90), n: num(row.resolved) },
    deflection: ratio(num(row.ai_resolved), num(row.resolved)),
    reopen: ratio(num(row.reopened), num(row.resolved_events)),
    sla: {
      firstResponse: ratio(num(row.fr_sla_met), num(row.fr_sla_eligible)),
      resolution: ratio(num(row.res_sla_met), num(row.res_sla_eligible)),
    },
  };
}

/** Tickets created and resolved per day (or per week for ranges over 62 days), empty buckets included. UTC. */
export async function volume(actor: Actor, input: z.input<typeof ReportFiltersInput>): Promise<Volume> {
  const { filters: f, where, db } = await prepare(actor, input);
  const days = (Date.parse(f.to) - Date.parse(f.from)) / 86_400_000;
  const interval = days > 62 ? "week" : "day";
  const step = interval === "week" ? sql`interval '1 week'` : sql`interval '1 day'`;
  const unit = interval === "week" ? sql`'week'` : sql`'day'`;
  const rows = (await db.execute(sql`
    with t as ${filteredTickets(where)},
    buckets as (
      select generate_series(date_trunc(${unit}, ${f.from}::timestamptz at time zone 'UTC'),
                             (${f.to}::timestamptz - interval '1 microsecond') at time zone 'UTC', ${step}) as bucket
    ),
    events as (
      select e.type, date_trunc(${unit}, e.created_at at time zone 'UTC') as bucket
      from ticket_events e join t on t.id = e.ticket_id
      where e.type in ('created', 'resolved') and ${range(f, sql`e.created_at`)}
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
    with t as ${filteredTickets(where)}
    select
      count(*) filter (where now() - t.created_at < interval '1 day')::int as lt1,
      count(*) filter (where now() - t.created_at >= interval '1 day' and now() - t.created_at < interval '3 days')::int as d1to3,
      count(*) filter (where now() - t.created_at >= interval '3 days' and now() - t.created_at < interval '7 days')::int as d3to7,
      count(*) filter (where now() - t.created_at >= interval '7 days')::int as gt7
    from t where ${IS_OPEN}`)) as unknown as Record<string, unknown>[];
  return BACKLOG_BUCKETS.map((b) => ({ key: b.key, label: b.label, count: num(row[b.key]) }));
}

/** Open tickets per assignee now, and tickets resolved in range per assignee. */
export async function workload(actor: Actor, input: z.input<typeof ReportFiltersInput>): Promise<WorkloadRow[]> {
  const { filters: f, where, db } = await prepare(actor, input);
  const rows = (await db.execute(sql`
    with t as ${filteredTickets(where)},
    counts as (
      select t.assignee_id,
        count(*) filter (where ${IS_OPEN})::int as open,
        count(*) filter (where ${IS_DONE} and ${range(f, sql`t.resolved_at`)})::int as resolved
      from t group by t.assignee_id
    )
    select u.id::text as assignee_id, u.name, coalesce(c.open, 0) as open, coalesce(c.resolved, 0) as resolved
    from users u left join counts c on c.assignee_id = u.id
    where u.role in ('agent', 'admin')
    union all
    select null, 'Unassigned', c.open, c.resolved from counts c where c.assignee_id is null
    order by open desc, resolved desc, name`)) as unknown as { assignee_id: string | null; name: string; open: number; resolved: number }[];
  return rows.map((r) => ({ assigneeId: r.assignee_id, name: r.name, open: num(r.open), resolved: num(r.resolved) }));
}

/** Tokens and cost per model for AI runs in range, priced from Settings > AI. */
export async function aiCost(actor: Actor, input: z.input<typeof ReportFiltersInput>): Promise<AiCost> {
  const { filters: f, where, db } = await prepare(actor, input);
  const rows = (await db.execute(sql`
    with t as ${filteredTickets(where)}
    select r.provider, r.model, count(*)::int as runs,
      coalesce(sum(r.input_tokens), 0)::bigint as input_tokens, coalesce(sum(r.output_tokens), 0)::bigint as output_tokens
    from ai_runs r join t on t.id = r.ticket_id
    where ${range(f, sql`r.created_at`)} and r.input_tokens + r.output_tokens > 0
    group by r.provider, r.model order by r.provider, r.model`)) as unknown as {
    provider: string;
    model: string;
    runs: number;
    input_tokens: string;
    output_tokens: string;
  }[];
  const stored = await getSetting("ai");
  const prices: Record<string, { input: number; output: number }> = { ...DEFAULT_PRICES, ...(stored.prices ?? {}) };
  const models = rows.map((r): AiCostRow => {
    const price = prices[r.model];
    const inputTokens = num(r.input_tokens);
    const outputTokens = num(r.output_tokens);
    return {
      provider: r.provider,
      model: r.model,
      runs: num(r.runs),
      inputTokens,
      outputTokens,
      // Prices are USD per million tokens.
      costUsd: price ? (inputTokens * price.input + outputTokens * price.output) / 1_000_000 : null,
    };
  });
  return {
    models,
    totalUsd: models.reduce((sum, m) => sum + (m.costUsd ?? 0), 0),
    unpricedModels: models.filter((m) => m.costUsd === null).map((m) => m.model),
  };
}

const BUILT_IN_LABELS: Record<(typeof BUILT_IN_GROUPS)[number], string> = {
  status: "Status",
  priority: "Priority",
  category: "Category",
  assignee: "Assignee",
  channel: "Channel",
  tag: "Tag",
};

/**
 * One row per value of any field (Rule 7): created, open, resolved,
 * AI-resolved, median times and SLA breaches. Multi-select fields and tags
 * count a ticket once under each of its values.
 */
export async function breakdown(actor: Actor, input: z.input<typeof BreakdownInput>): Promise<Breakdown> {
  assertCan(actor, "reports.read");
  const { filters: f, groupBy } = parseInput(BreakdownInput, input);
  const fields = await loadFields();
  const where = fieldFilters(f, fields);
  const db = getDb();

  // The value each ticket is grouped under, as "lateral (... ) grp(g)".
  let groupSource: SQL;
  let groupLabel: string;
  let label: (value: string | null) => string = (v) => v ?? "(none)";
  if (groupBy === "none") {
    groupSource = sql`(select null::text) grp(g)`;
    groupLabel = "All tickets";
    label = () => "All tickets";
  } else if (groupBy === "tag") {
    groupSource = sql`unnest(case when cardinality(t.tags) > 0 then t.tags else array[null]::text[] end) grp(g)`;
    groupLabel = BUILT_IN_LABELS.tag;
  } else if (groupBy === "assignee") {
    groupSource = sql`(select t.assignee_id::text) grp(g)`;
    groupLabel = BUILT_IN_LABELS.assignee;
  } else if ((["status", "priority", "category", "channel"] as const).includes(groupBy as "status")) {
    const column = { status: sql`t.status`, priority: sql`t.priority`, category: sql`t.category`, channel: sql`t.channel` }[
      groupBy as "status" | "priority" | "category" | "channel"
    ];
    groupSource = sql`(select ${column}::text) grp(g)`;
    groupLabel = BUILT_IN_LABELS[groupBy as "status"];
  } else if (groupBy.startsWith("custom.")) {
    const key = groupBy.slice("custom.".length);
    const def = fields.find((d) => d.key === key);
    if (!def) throw new ValidationFailed({ groupBy: "There is no custom field with this key" });
    groupLabel = def.label;
    groupSource =
      def.type === "multiselect"
        ? sql`jsonb_array_elements_text(case when jsonb_typeof(t.custom -> ${key}) = 'array' and jsonb_array_length(t.custom -> ${key}) > 0
              then t.custom -> ${key} else '[null]'::jsonb end) grp(g)`
        : sql`(select t.custom ->> ${key}) grp(g)`;
    if (def.options.length) {
      label = (v) => (v === null ? "(none)" : (def.options.find((o) => o.value === v)?.label ?? v));
    }
  } else {
    throw new ValidationFailed({ groupBy: "Group by a built-in field or custom.<key>" });
  }

  const rows = (await db.execute(sql`
    with t as ${filteredTickets(where)},
    g as (
      select t.*, grp.g as group_value,
        exists (select 1 from ticket_events e where e.ticket_id = t.id and e.type = 'created' and ${range(f, sql`e.created_at`)}) as created_in_range,
        (${IS_DONE} and ${range(f, sql`t.resolved_at`)}) as resolved_in_range,
        (select count(*) from ticket_events e where e.ticket_id = t.id and e.type = 'sla_breached' and ${range(f, sql`e.created_at`)}) as breaches,
        -- SLA compliance per ticket, the same rules as overview().
        (t.first_response_due_at is not null and (t.first_response_at is not null or t.first_response_due_at <= now())
          and ${range(f, sql`least(coalesce(t.first_response_at, t.first_response_due_at), t.first_response_due_at)`)}) as fr_eligible,
        (t.first_response_due_at is not null and t.first_response_at is not null and t.first_response_at <= t.first_response_due_at
          and ${range(f, sql`least(t.first_response_at, t.first_response_due_at)`)}) as fr_met,
        (t.resolution_due_at is not null and ((${IS_DONE} and t.resolved_at is not null) or t.resolution_due_at <= now())
          and ${range(f, sql`least(coalesce(case when ${IS_DONE} then t.resolved_at end, t.resolution_due_at), t.resolution_due_at)`)}) as res_eligible,
        (t.resolution_due_at is not null and ${IS_DONE} and t.resolved_at is not null and t.resolved_at <= t.resolution_due_at
          and ${range(f, sql`least(t.resolved_at, t.resolution_due_at)`)}) as res_met
      from t cross join lateral ${groupSource}
    )
    select g.group_value,
      ${groupBy === "assignee" ? sql`(select u.name from users u where u.id::text = g.group_value)` : sql`null::text`} as assignee_name,
      count(*) filter (where g.created_in_range)::int as created,
      count(*) filter (where g.status = any(${textArray(OPEN_STATUSES)}))::int as open,
      count(*) filter (where g.resolved_in_range)::int as resolved,
      count(*) filter (where g.resolved_in_range and g.resolved_by = 'ai' and not exists (
        select 1 from messages m where m.ticket_id = g.id and m.direction = 'out' and m.visibility = 'public' and m.author_type = 'agent'))::int as ai_resolved,
      percentile_cont(0.5) within group (order by extract(epoch from g.first_response_at - g.created_at))
        filter (where ${range(f, sql`g.first_response_at`)}) as fr_median,
      percentile_cont(0.5) within group (order by extract(epoch from g.resolved_at - g.created_at))
        filter (where g.resolved_in_range) as res_median,
      coalesce(sum(g.breaches), 0)::int as sla_breaches,
      count(*) filter (where g.fr_eligible)::int as fr_eligible,
      count(*) filter (where g.fr_met)::int as fr_met,
      count(*) filter (where g.res_eligible)::int as res_eligible,
      count(*) filter (where g.res_met)::int as res_met
    from g
    group by g.group_value
    order by count(*) filter (where g.created_in_range) desc, g.group_value nulls last`)) as unknown as {
    group_value: string | null;
    assignee_name: string | null;
    created: number;
    open: number;
    resolved: number;
    ai_resolved: number;
    fr_median: number | null;
    res_median: number | null;
    sla_breaches: number;
    fr_eligible: number;
    fr_met: number;
    res_eligible: number;
    res_met: number;
  }[];

  return {
    groupBy,
    groupLabel,
    rows: rows
      .map((r) => ({
        group: r.group_value,
        label: groupBy === "assignee" ? (r.group_value === null ? "Unassigned" : (r.assignee_name ?? r.group_value)) : label(r.group_value),
        created: num(r.created),
        open: num(r.open),
        resolved: num(r.resolved),
        aiResolved: num(r.ai_resolved),
        firstResponseMedian: numOrNull(r.fr_median),
        resolutionMedian: numOrNull(r.res_median),
        slaBreaches: num(r.sla_breaches),
        slaFirstResponse: ratio(num(r.fr_met), num(r.fr_eligible)),
        slaResolution: ratio(num(r.res_met), num(r.res_eligible)),
      }))
      // Groups with nothing in range and nothing open are noise.
      .filter((r) => r.created + r.open + r.resolved + r.slaBreaches + r.slaFirstResponse.denominator + r.slaResolution.denominator > 0),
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
    select distinct category from tickets where category is not null and category <> '' order by category limit 200`)) as unknown as { category: string }[];
  return rows.map((r) => r.category);
}

/** People who can be assignees, for the assignee filter. */
export async function listReportAssignees(actor: Actor): Promise<{ id: string; name: string }[]> {
  assertCan(actor, "reports.read");
  return (await getDb().execute(sql`
    select id::text as id, name from users where role in ('agent', 'admin') order by name`)) as unknown as { id: string; name: string }[];
}

// What run() can return: a breakdown column, by metric id.
const RUN_METRICS = {
  tickets_created: "created",
  tickets_open: "open",
  tickets_resolved: "resolved",
  ai_resolved: "aiResolved",
  first_response_median: "firstResponseMedian",
  resolution_median: "resolutionMedian",
  sla_breaches: "slaBreaches",
} as const satisfies Record<string, keyof BreakdownRow>;

/**
 * The generic contract (v1.5 REST API and MCP): one metric, optionally
 * grouped by any field. `filters` takes the same keys as ReportFiltersInput.
 */
export async function run(actor: Actor, input: z.input<typeof RunReportInput>): Promise<ReportResult> {
  assertCan(actor, "reports.read");
  const data = parseInput(RunReportInput, input);
  const column = RUN_METRICS[data.metric as keyof typeof RUN_METRICS];
  if (!column) {
    throw new ValidationFailed({ metric: `Use one of: ${Object.keys(RUN_METRICS).join(", ")}` });
  }
  const result = await breakdown(actor, {
    filters: { ...(data.filters as object), from: data.from, to: data.to } as z.input<typeof ReportFiltersInput>,
    groupBy: data.groupBy ?? "none",
  });
  return {
    metric: data.metric,
    rows: result.rows.map((r) => ({ group: data.groupBy ? r.group : null, value: (r[column] as number | null) ?? 0 })),
  };
}
