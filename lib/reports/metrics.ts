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

export type MetricId =
  | "tickets_created"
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
  | "sla_breaches";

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
    definition: "Count of tickets whose \"created\" event is in range.",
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
      "Sum of tokens times the price per million tokens set for each model in Settings > AI, over AI runs in range. Models without a price are listed but not added to the total.",
    rangeAppliesTo: "AI run time",
  },
  sla_first_response_compliance: {
    id: "sla_first_response_compliance",
    label: "First response SLA",
    definition:
      "Tickets with a first response target whose first response came on or before first_response_due_at, divided by tickets with that target that have responded or whose due time has passed.",
    rangeAppliesTo: "the earlier of first_response_at and first_response_due_at",
  },
  sla_resolution_compliance: {
    id: "sla_resolution_compliance",
    label: "Resolution SLA",
    definition:
      "Tickets with a resolution target resolved on or before resolution_due_at (current cycle), divided by tickets with that target that are resolved or whose due time has passed.",
    rangeAppliesTo: "the earlier of resolved_at and resolution_due_at",
  },
  sla_breaches: {
    id: "sla_breaches",
    label: "SLA breaches",
    definition: "Count of \"sla_breached\" events in range (first response and resolution, every cycle).",
    rangeAppliesTo: "sla_breached event",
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
