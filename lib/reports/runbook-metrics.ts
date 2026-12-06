// SQL building blocks for the HR Runbook metrics (lib/services/reports-runbooks.ts).
//
// Runbook metrics count runbooks, not tickets: each row is a `runbooks r`
// joined to its runbook ticket `t`, so department scoping, the confidential
// flag and every ticket field still apply through that ticket. "Overdue
// tasks" is the exception: its rows are the task tickets themselves, aliased
// `t` (see IS_OVERDUE_TASK).
//
// What each number means is written out in lib/reports/metrics.ts and
// docs/reporting-views.md.

import { sql, type SQL } from "drizzle-orm";
import type { RunbookMetricId } from "@/lib/reports/catalog";
import { IS_OVERDUE, IS_RUNBOOK_TASK, inRange, type Range } from "@/lib/reports/sql";

/**
 * The offboarding task whose completion means "access removed": blocking
 * sign-in and revoking sessions. Templates keep this key for that step (the
 * starter templates do), so the metric reads the same across versions.
 */
export const REMOVE_ACCESS_TASK_KEY = "block_signin";

/** A runbook's task tickets, aliased "task", for the runbook aliased "r". */
const tasksOf = sql`tickets task where task.runbook_id = r.id and task.task_key is not null`;

/** Task tickets of runbook "r" marked Day-1-blocking in the template version the runbook started with. */
const DAY1_TASKS = sql`${tasksOf} and exists (
  select 1 from runbook_template_tasks tt
  where tt.template_id = r.template_id and tt.version = r.template_version and tt.key = task.task_key and tt.day1_blocking)`;

const RESOLVED = sql`task.status in ('resolved', 'closed') and task.resolved_at is not null`;

/** Midnight at the start of the runbook's key date, in the runbook's own time zone (else the org's). */
export const anchorStart = (orgTimeZone: string) => sql`(r.anchor_date::timestamp at time zone coalesce(r.timezone, ${orgTimeZone}))`;

/** The moment an offboarding's access must end: its cut-off, else the start of the last day. */
const cutoffOf = (orgTimeZone: string) => sql`coalesce(r.cutoff_at, ${anchorStart(orgTimeZone)})`;

/** When the last Day-1-blocking task was done, or null while any is still open (or there are none). */
export const day1DoneAt = sql`(
  select case when count(*) > 0 and bool_and(${RESOLVED}) then max(task.resolved_at) end
  from ${DAY1_TASKS})`;

/** Seconds from the cut-off to the remove-access task being done (0 if done by the cut-off); null until it's done. */
export const removeAccessSeconds = (orgTimeZone: string) => sql`(
  select greatest(0, extract(epoch from task.resolved_at - ${cutoffOf(orgTimeZone)}))
  from ${tasksOf} and task.task_key = ${REMOVE_ACCESS_TASK_KEY} and ${RESOLVED}
  order by task.resolved_at limit 1)`;

/** Columns for one aggregate row of runbook metrics over runbooks "r" (with their ticket "t" and lateral "rb"). */
export function runbookAggregates(range: Range, orgTimeZone: string): SQL {
  const live = sql`r.state <> 'cancelled'`;
  const started = inRange(range, sql`r.started_at`);
  const anchor = anchorStart(orgTimeZone);
  const ready = sql`r.kind = 'onboarding' and ${live} and ${started} and rb.day1_done_at is not null`;
  const onboardingDue = sql`r.kind = 'onboarding' and ${live} and r.started_at is not null
    and ${inRange(range, anchor)} and ${anchor} <= now()
    and exists (select 1 from ${DAY1_TASKS})`;
  const removed = sql`r.kind = 'offboarding' and ${live} and ${inRange(range, cutoffOf(orgTimeZone))} and rb.remove_access_seconds is not null`;
  return sql`
    count(*) filter (where ${started})::int as started,
    count(*) filter (where r.state = 'complete' and ${inRange(range, sql`r.completed_at`)})::int as completed,
    percentile_cont(0.5) within group (order by extract(epoch from rb.day1_done_at - r.started_at)) filter (where ${ready}) as ready_median,
    count(*) filter (where ${ready})::int as ready_n,
    count(*) filter (where ${onboardingDue} and rb.day1_done_at is not null and rb.day1_done_at < ${anchor})::int as day1_ready,
    count(*) filter (where ${onboardingDue})::int as day1_eligible,
    percentile_cont(0.5) within group (order by rb.remove_access_seconds) filter (where ${removed}) as remove_median,
    count(*) filter (where ${removed})::int as remove_n,
    count(*) filter (where r.state = 'requested')::int as open_requested,
    count(*) filter (where r.state = 'active')::int as open_active`;
}

/** The per-runbook values the aggregates read, as a lateral "rb". */
export const runbookLateral = (orgTimeZone: string) =>
  sql`lateral (select ${day1DoneAt} as day1_done_at, ${removeAccessSeconds(orgTimeZone)} as remove_access_seconds) rb`;

/** The timestamp a runbook metric is "about", which decides its bucket on a chart over time. */
export function runbookBucketTimestamp(metric: RunbookMetricId, orgTimeZone: string): SQL {
  switch (metric) {
    case "runbooks_completed":
      return sql`r.completed_at`;
    case "runbook_day1_ready_rate":
      return anchorStart(orgTimeZone);
    case "runbook_access_removed_median":
      return cutoffOf(orgTimeZone);
    default:
      // Started counts and time to ready are both about when the runbook started.
      return sql`r.started_at`;
  }
}

/** Open runbook task tickets past their due time, on task tickets aliased "t". */
export const IS_OVERDUE_TASK = sql`${IS_RUNBOOK_TASK} and ${IS_OVERDUE}`;
