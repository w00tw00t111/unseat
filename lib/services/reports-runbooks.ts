// HR Runbook reports: the Runbooks section on /reports, and the runbook
// metrics in the report builder (runReport in lib/services/reports.ts calls
// runbookRows for them).
//
// The definitions are in lib/reports/metrics.ts and the SQL pieces in
// lib/reports/runbook-metrics.ts. Scoping works like every other report
// (docs/decisions.md D171): a runbook counts when its runbook ticket is one
// the viewer may see, which already narrows confidential runbooks to admins,
// the assignee and collaborators. Overdue tasks are scoped by the task
// tickets themselves.

import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb, type Db } from "@/lib/db/client";
import type { RunbookMetricId } from "@/lib/reports/catalog";
import { IS_OVERDUE_TASK, runbookAggregates, runbookBucketTimestamp, runbookLateral } from "@/lib/reports/runbook-metrics";
import { groupSpec, groupValue, labelFor, ticketScope, type FieldFilters, type GroupSpec, type Range, type ReportField } from "@/lib/reports/sql";
import {
  bucketOf,
  num,
  numOrNull,
  orgTimeZone,
  prepare,
  ratio,
  runReportQuery,
  scopedFilters,
  type Bucketing,
  type Keep,
  type Ratio,
  type ReportFiltersInput,
  type SimpleRow,
} from "./report-query";
import { loadTeamNodes } from "./teams";

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type RunbookOverview = {
  started: number;
  completed: number;
  /** Seconds from starting an onboarding to its last Day-1-blocking task done. */
  timeToReady: { median: number | null; n: number };
  /** Onboardings ready before their start date, of those whose start date came in range. */
  day1Readiness: Ratio;
  /** Seconds from an offboarding's cut-off to sign-in being blocked (0 = on time). */
  accessRemoval: { median: number | null; n: number };
  /** Right now, whatever the date range. */
  open: { requested: number; active: number };
};

export type OverdueTaskRow = { teamId: string | null; label: string; count: number };

/** Every runbook metric for one group (and bucket). */
type RunbookAgg = {
  group: string | null;
  bucket: string | null;
  started: number;
  completed: number;
  readyMedian: number | null;
  readyN: number;
  day1Ready: number;
  day1Eligible: number;
  removeMedian: number | null;
  removeN: number;
  openRequested: number;
  openActive: number;
};

const emptyAgg = (): RunbookAgg => ({
  group: null,
  bucket: null,
  started: 0,
  completed: 0,
  readyMedian: null,
  readyN: 0,
  day1Ready: 0,
  day1Eligible: 0,
  removeMedian: null,
  removeN: 0,
  openRequested: 0,
  openActive: 0,
});


// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/**
 * The one query behind the runbook numbers: one row per runbook "r" with its
 * runbook ticket "t", under each of its group values. `where` is the
 * scoped field filters on "t".
 */
async function aggregate(db: Db, range: Range, where: SQL, spec: GroupSpec, timeZone: string, options: { keep?: Keep; bucket?: Bucketing } = {}): Promise<RunbookAgg[]> {
  const bucket = options.bucket;
  const rows = await runReportQuery(
    db,
    sql`
    select x.group_value, ${bucket ? bucketOf(bucket.ts, bucket) : sql`null::text`} as bucket, ${runbookAggregates(range, timeZone)}
    from runbooks r
      join tickets t on t.id = r.ticket_id
      cross join ${runbookLateral(timeZone)}
      cross join lateral (select distinct ${groupValue(options.keep)} as group_value from ${spec.source}) x
    where ${where}
    group by 1, 2`,
  );
  return rows.map((row) => ({
    group: (row.group_value as string | null) ?? null,
    bucket: (row.bucket as string | null) ?? null,
    started: num(row.started),
    completed: num(row.completed),
    readyMedian: numOrNull(row.ready_median),
    readyN: num(row.ready_n),
    day1Ready: num(row.day1_ready),
    day1Eligible: num(row.day1_eligible),
    removeMedian: numOrNull(row.remove_median),
    removeN: num(row.remove_n),
    openRequested: num(row.open_requested),
    openActive: num(row.open_active),
  }));
}

/**
 * Overdue task tickets per group, right now. The filters apply to the task
 * tickets, always with "is runbook task" on (these rows are tasks by
 * definition, whatever that filter says).
 */
async function overdueCounts(db: Db, actor: Actor, filters: FieldFilters, fields: ReportField[], spec: GroupSpec, keep?: Keep): Promise<SimpleRow[]> {
  const where = scopedFilters(actor, { ...filters, isRunbookTask: true }, fields);
  const rows = (await runReportQuery(
    db,
    sql`
    select x.group_value, count(*)::int as value
    from tickets t cross join lateral (select distinct ${groupValue(keep)} as group_value from ${spec.source}) x
    where ${IS_OVERDUE_TASK} and ${where}
    group by 1`,
  )) as unknown as { group_value: string | null; value: number }[];
  return rows.map((row) => ({ group: row.group_value, bucket: null, value: num(row.value), n: num(row.value) }));
}

/** A runbook metric's value from the shared counts. */
function cellOf(metric: Exclude<RunbookMetricId, "runbook_tasks_overdue">, a: RunbookAgg): { value: number | null; n: number } {
  switch (metric) {
    case "runbooks_started":
      return { value: a.started, n: a.started };
    case "runbooks_completed":
      return { value: a.completed, n: a.completed };
    case "runbook_ready_median":
      return { value: a.readyMedian, n: a.readyN };
    case "runbook_day1_ready_rate":
      return { value: ratio(a.day1Ready, a.day1Eligible).rate, n: a.day1Eligible };
    case "runbook_access_removed_median":
      return { value: a.removeMedian, n: a.removeN };
    case "runbooks_open":
      return { value: a.openRequested + a.openActive, n: a.openRequested + a.openActive };
  }
}

export type RunbookQuery = { actor: Actor; filters: FieldFilters; fields: ReportField[]; range: Range; timeZone: string };

/**
 * One runbook metric per group (and bucket), in the shape the report builder
 * reads. Groups with nothing in them are left out.
 */
export async function runbookRows(db: Db, metric: RunbookMetricId, q: RunbookQuery, spec: GroupSpec, keep?: Keep, bucket?: Omit<Bucketing, "ts">): Promise<SimpleRow[]> {
  if (metric === "runbook_tasks_overdue") return overdueCounts(db, q.actor, q.filters, q.fields, spec, keep);
  const where = scopedFilters(q.actor, q.filters, q.fields);
  const rows = await aggregate(db, q.range, where, spec, q.timeZone, {
    keep,
    bucket: bucket ? { ...bucket, ts: runbookBucketTimestamp(metric, q.timeZone) } : undefined,
  });
  // A group counts only when this metric has something in it: "Complete" has
  // runbooks, but none of them is open, so it isn't a row of Open runbooks.
  return rows.map((a) => ({ group: a.group, bucket: a.bucket, ...cellOf(metric, a) })).filter((row) => row.n > 0);
}

// ---------------------------------------------------------------------------
// The Runbooks section on /reports
// ---------------------------------------------------------------------------

/** The headline runbook numbers for the date range, plus what's open now. */
export async function runbookOverview(actor: Actor, input: z.input<typeof ReportFiltersInput>): Promise<RunbookOverview> {
  const { filters, fields, where, db } = await prepare(actor, input);
  const timeZone = await orgTimeZone();
  const a = (await aggregate(db, filters, where, groupSpec("none", fields), timeZone))[0] ?? emptyAgg();
  return {
    started: a.started,
    completed: a.completed,
    timeToReady: { median: a.readyMedian, n: a.readyN },
    day1Readiness: ratio(a.day1Ready, a.day1Eligible),
    accessRemoval: { median: a.removeMedian, n: a.removeN },
    open: { requested: a.openRequested, active: a.openActive },
  };
}

/**
 * Overdue runbook tasks right now, per department, most first. A task counts
 * under its department and each parent department (like every report grouped
 * by department), so the inbox link for a row, which includes sub-departments,
 * finds the same tasks.
 */
export async function overdueTasksByDepartment(actor: Actor, input: z.input<typeof ReportFiltersInput>): Promise<OverdueTaskRow[]> {
  const { filters, fields, db } = await prepare(actor, input);
  const spec = groupSpec("team", fields);
  const rows = await overdueCounts(db, actor, filters, fields, spec);
  const teams = new Map((await loadTeamNodes(db)).map((t) => [t.id, t.label]));
  return rows
    .map((r) => ({ teamId: r.group, label: r.group === null ? "No department" : labelFor(r.group, spec.labelling, new Map(), teams), count: r.value ?? 0 }))
    .sort((a, b) => b.count - a.count || (a.teamId === null ? 1 : b.teamId === null ? -1 : a.label.localeCompare(b.label)));
}

/** Whether this person can see any runbook at all, so the section can explain itself on an install that has none. */
export async function hasRunbooks(actor: Actor): Promise<boolean> {
  assertCan(actor, "reports.read");
  const rows = (await getDb().execute(sql`
    select 1 from runbooks r join tickets t on t.id = r.ticket_id where ${ticketScope(actor)} limit 1`)) as unknown as unknown[];
  return rows.length > 0;
}
