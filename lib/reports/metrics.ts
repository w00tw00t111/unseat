// What every number on the Reports page means.
//
// These definitions are the contract: the SQL in lib/services/reports.ts
// implements them, the Reports page shows them as help text, and
// docs/reporting-views.md repeats them for people building their own
// dashboards. If you change how a metric is counted, change it here first.
//
// "In range" always means from <= timestamp < to. Time metrics are shown as
// the median and the 90th percentile, never only as an average, because a few
// very slow tickets make an average look worse (or better) than most
// customers' experience.
//
// Merged tickets (v1.3): a ticket merged into another one is a duplicate, not
// a separate issue, so every per-ticket metric leaves out tickets with
// merged_into_id set, unless the "Include merged tickets" filter is on (or
// "Is merged" asks for them). Counts of things that really happened on a
// ticket before it was merged (SLA breaches, AI cost, the merges themselves)
// keep them. Split and cloned tickets are real new issues and always count.

export type MetricId =
  | "tickets_created"
  | "tickets_merged"
  | "tickets_split"
  | "tickets_resolved"
  | "tickets_open"
  | "ai_resolved"
  | "first_response_time"
  | "resolution_time"
  | "ai_resolved_rate"
  | "reopen_rate"
  | "backlog_by_age"
  | "agent_workload"
  | "ai_cost"
  | "sla_first_response_compliance"
  | "sla_resolution_compliance"
  | "sla_breaches"
  | "runbooks_started"
  | "runbooks_completed"
  | "runbook_time_to_ready"
  | "runbook_day1_readiness"
  | "runbook_access_removal"
  | "runbooks_open"
  | "runbook_tasks_overdue";

export type MetricDefinition = {
  id: MetricId;
  label: string;
  /** Plain-English definition, shown as help text. */
  definition: string;
  /** Which timestamp the date range filters on ("now" = a snapshot that ignores the range). */
  rangeAppliesTo: string;
};

export const METRICS: Record<MetricId, MetricDefinition> = {
  tickets_created: {
    id: "tickets_created",
    label: "Tickets created",
    definition: "Count of tickets whose \"created\" event is in range, leaving out tickets merged into another one. Split and cloned tickets count.",
    rangeAppliesTo: "created event",
  },
  tickets_merged: {
    id: "tickets_merged",
    label: "Tickets merged",
    definition:
      "Count of \"merged_into\" events in range: duplicates combined into another ticket, which Tickets created leaves out. A merge that was undone later (an \"unmerged\" event after it) doesn't count. Counted even with Include merged tickets off.",
    rangeAppliesTo: "merged_into event",
  },
  tickets_split: {
    id: "tickets_split",
    label: "Tickets split",
    definition: "Tickets with created_via = split whose \"created\" event is in range (also counted in Tickets created).",
    rangeAppliesTo: "created event",
  },
  tickets_resolved: {
    id: "tickets_resolved",
    label: "Tickets resolved",
    definition: "Tickets that are resolved or closed now and were last resolved in range.",
    rangeAppliesTo: "resolved_at",
  },
  tickets_open: {
    id: "tickets_open",
    label: "Open tickets",
    definition: "Tickets that are new, open or pending right now.",
    rangeAppliesTo: "now",
  },
  ai_resolved: {
    id: "ai_resolved",
    label: "Resolved by AI",
    definition: "Tickets resolved in range with resolved_by = AI and no public reply from an agent (the top half of the AI-resolved rate).",
    rangeAppliesTo: "resolved_at",
  },
  first_response_time: {
    id: "first_response_time",
    label: "First response time",
    definition:
      "first_response_at minus created_at, for tickets whose first response is in range. The first response is the first public reply to the requester by an agent or the AI.",
    rangeAppliesTo: "first_response_at",
  },
  resolution_time: {
    id: "resolution_time",
    label: "Resolution time",
    definition:
      "resolved_at minus created_at, for tickets resolved in range. If a ticket was reopened, the latest resolve counts.",
    rangeAppliesTo: "resolved_at",
  },
  ai_resolved_rate: {
    id: "ai_resolved_rate",
    label: "AI-resolved rate (deflection)",
    definition:
      "Tickets resolved in range with resolved_by = AI and no public reply from an agent, divided by all tickets resolved in range.",
    rangeAppliesTo: "resolved_at",
  },
  reopen_rate: {
    id: "reopen_rate",
    label: "Reopen rate",
    definition:
      "Tickets with a \"resolved\" event in range that were reopened afterwards, divided by all tickets with a \"resolved\" event in range.",
    rangeAppliesTo: "resolved event",
  },
  backlog_by_age: {
    id: "backlog_by_age",
    label: "Backlog by age",
    definition: "Tickets that are new, open or pending right now, bucketed by age: under 1 day, 1 to 3, 3 to 7, over 7 days.",
    rangeAppliesTo: "now",
  },
  agent_workload: {
    id: "agent_workload",
    label: "Agent workload",
    definition: "Open tickets per assignee right now, and tickets resolved in range per assignee.",
    rangeAppliesTo: "now (open) and resolved_at (resolved)",
  },
  ai_cost: {
    id: "ai_cost",
    label: "AI cost",
    definition:
      "Sum of tokens times the price per million tokens set for each model in Settings > AI, over AI runs in range (merged tickets included: the money was spent). Models without a price are listed but not added to the total.",
    rangeAppliesTo: "AI run time",
  },
  sla_first_response_compliance: {
    id: "sla_first_response_compliance",
    label: "First response SLA",
    definition:
      "Tickets with a first response target whose first response came on or before first_response_due_at, divided by tickets with that target that have responded or whose due time has passed. Merged tickets are left out of both.",
    rangeAppliesTo: "the earlier of first_response_at and first_response_due_at",
  },
  sla_resolution_compliance: {
    id: "sla_resolution_compliance",
    label: "Resolution SLA",
    definition:
      "Tickets with a resolution target resolved on or before resolution_due_at (current cycle), divided by tickets with that target that are resolved or whose due time has passed. Merged tickets are left out of both.",
    rangeAppliesTo: "the earlier of resolved_at and resolution_due_at",
  },
  sla_breaches: {
    id: "sla_breaches",
    label: "SLA breaches",
    definition:
      "Count of \"sla_breached\" events in range (first response and resolution, every cycle), including breaches on a ticket before it was merged into another one.",
    rangeAppliesTo: "sla_breached event",
  },

  // HR Runbooks (v1.2). These count runbooks (one per runbook ticket, so the
  // runbook ticket's fields filter and group them), except overdue tasks,
  // which counts task tickets. The SQL is lib/reports/runbook-metrics.ts.
  runbooks_started: {
    id: "runbooks_started",
    label: "Runbooks started",
    definition: "Runbooks whose started_at is in range (a requested runbook counts once an agent starts it).",
    rangeAppliesTo: "started_at",
  },
  runbooks_completed: {
    id: "runbooks_completed",
    label: "Runbooks completed",
    definition: "Runbooks in state complete whose completed_at (every task resolved or closed) is in range. Cancelled runbooks don't count.",
    rangeAppliesTo: "completed_at",
  },
  runbook_time_to_ready: {
    id: "runbook_time_to_ready",
    label: "Time to ready",
    definition:
      "For onboarding runbooks started in range and not cancelled: the time from started_at to the last Day-1-blocking task (in the template version the runbook started with) being resolved. Runbooks with an open Day-1-blocking task, or none at all, aren't counted. Shown as the median.",
    rangeAppliesTo: "started_at",
  },
  runbook_day1_readiness: {
    id: "runbook_day1_readiness",
    label: "Day-1 readiness",
    definition:
      "Onboarding runbooks (started, not cancelled, with at least one Day-1-blocking task) whose start date is in range and has arrived, where every Day-1-blocking task was resolved before midnight at the start of the start date in the runbook's time zone, divided by all such runbooks.",
    rangeAppliesTo: "anchor_date (the start date)",
  },
  runbook_access_removal: {
    id: "runbook_access_removal",
    label: "Access removed after the last day",
    definition:
      "For offboarding runbooks (not cancelled) whose cut-off (cutoff_at, else midnight starting the last day) is in range: the time from the cut-off to the \"Block sign-in\" task (key block_signin) being resolved, 0 when it was done before the cut-off. Runbooks where it isn't done yet aren't counted. Shown as the median.",
    rangeAppliesTo: "cutoff_at (else anchor_date)",
  },
  runbooks_open: {
    id: "runbooks_open",
    label: "Open runbooks",
    definition: "Runbooks in state requested or active right now. Group by Runbook state to see each.",
    rangeAppliesTo: "now",
  },
  runbook_tasks_overdue: {
    id: "runbook_tasks_overdue",
    label: "Overdue runbook tasks",
    definition: "Runbook task tickets whose due_at has passed and that are not resolved or closed, right now. Grouped by department, a task counts under its department and each parent department.",
    rangeAppliesTo: "now",
  },
};

/** Backlog age buckets, in days: [label, from, to). */
export const BACKLOG_BUCKETS = [
  { key: "lt1", label: "Under 1 day", minDays: 0, maxDays: 1 },
  { key: "d1to3", label: "1 to 3 days", minDays: 1, maxDays: 3 },
  { key: "d3to7", label: "3 to 7 days", minDays: 3, maxDays: 7 },
  { key: "gt7", label: "Over 7 days", minDays: 7, maxDays: null },
] as const;

/** Statuses that count as open work. */
export const OPEN_STATUSES = ["new", "open", "pending"] as const;
/** Statuses that count as done. */
export const DONE_STATUSES = ["resolved", "closed"] as const;
