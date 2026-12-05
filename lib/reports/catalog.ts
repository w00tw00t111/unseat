// The metrics the report builder offers, and what each one can do.
//
// Every entry points at a definition in lib/reports/metrics.ts (the
// contract), so a saved report always means the same thing as the numbers
// on the Reports page.

import type { MetricId } from "@/lib/reports/metrics";

/** How a value is shown: a count, a duration in seconds, a rate from 0 to 1, or US dollars. */
export type MetricUnit = "count" | "duration" | "percent" | "usd";

export const BUILDER_METRIC_IDS = [
  "tickets_created",
  "tickets_resolved",
  "tickets_open",
  "ai_resolved",
  "ai_resolved_rate",
  "reopen_rate",
  "first_response_median",
  "first_response_p90",
  "resolution_median",
  "resolution_p90",
  "sla_first_response_compliance",
  "sla_resolution_compliance",
  "sla_breaches",
  "ai_cost",
] as const;
export type BuilderMetricId = (typeof BUILDER_METRIC_IDS)[number];

export type BuilderMetric = {
  id: BuilderMetricId;
  label: string;
  unit: MetricUnit;
  /** What it measures, in plain words, shown under the metric picker. */
  help: string;
  /** The documented definition this metric implements (the precise, technical version is in metrics.ts and docs). */
  definition: MetricId;
  /** A snapshot of right now: it ignores the date range and can't be drawn over time. */
  snapshot: boolean;
  /** Higher is better (for wording only; reports never colour good or bad). */
  higherIsBetter: boolean | null;
};

export const BUILDER_METRICS: Record<BuilderMetricId, BuilderMetric> = {
  tickets_created: { id: "tickets_created", label: "Tickets created", help: "How many tickets arrived in the date range.", unit: "count", definition: "tickets_created", snapshot: false, higherIsBetter: null },
  tickets_resolved: { id: "tickets_resolved", label: "Tickets resolved", help: "How many tickets were resolved in the date range and are still resolved or closed.", unit: "count", definition: "tickets_resolved", snapshot: false, higherIsBetter: true },
  tickets_open: { id: "tickets_open", label: "Open tickets (now)", help: "How many tickets are new, open or waiting right now. The date range doesn't apply.", unit: "count", definition: "tickets_open", snapshot: true, higherIsBetter: false },
  ai_resolved: { id: "ai_resolved", label: "Resolved by AI", help: "Tickets the AI resolved in the date range without a person replying to the requester.", unit: "count", definition: "ai_resolved", snapshot: false, higherIsBetter: true },
  ai_resolved_rate: { id: "ai_resolved_rate", label: "AI-resolved rate", help: "Of the tickets resolved in the date range, the share the AI resolved without a person replying.", unit: "percent", definition: "ai_resolved_rate", snapshot: false, higherIsBetter: true },
  reopen_rate: { id: "reopen_rate", label: "Reopen rate", help: "Of the tickets resolved in the date range, the share that were reopened afterwards.", unit: "percent", definition: "reopen_rate", snapshot: false, higherIsBetter: false },
  first_response_median: { id: "first_response_median", label: "First response time (median)", help: "Time from a ticket arriving to its first reply from a person or the AI. Half of tickets got a reply faster than this.", unit: "duration", definition: "first_response_time", snapshot: false, higherIsBetter: false },
  first_response_p90: { id: "first_response_p90", label: "First response time (90th percentile)", help: "Time from a ticket arriving to its first reply. 9 in 10 tickets got a reply faster than this, so it shows the slow cases.", unit: "duration", definition: "first_response_time", snapshot: false, higherIsBetter: false },
  resolution_median: { id: "resolution_median", label: "Resolution time (median)", help: "Time from a ticket arriving to it being resolved. Half were resolved faster than this. If a ticket was reopened, the last resolve counts.", unit: "duration", definition: "resolution_time", snapshot: false, higherIsBetter: false },
  resolution_p90: { id: "resolution_p90", label: "Resolution time (90th percentile)", help: "Time from a ticket arriving to it being resolved. 9 in 10 were resolved faster than this. If a ticket was reopened, the last resolve counts.", unit: "duration", definition: "resolution_time", snapshot: false, higherIsBetter: false },
  sla_first_response_compliance: {
    id: "sla_first_response_compliance",
    label: "First response SLA met", help: "Of the tickets with a first-reply target that were answered or came due in the date range, the share answered in time.",
    unit: "percent",
    definition: "sla_first_response_compliance",
    snapshot: false,
    higherIsBetter: true,
  },
  sla_resolution_compliance: {
    id: "sla_resolution_compliance",
    label: "Resolution SLA met", help: "Of the tickets with a resolution target that were resolved or came due in the date range, the share resolved in time.",
    unit: "percent",
    definition: "sla_resolution_compliance",
    snapshot: false,
    higherIsBetter: true,
  },
  sla_breaches: { id: "sla_breaches", label: "SLA breaches", help: "How many times a ticket missed its first-reply or resolution target in the date range.", unit: "count", definition: "sla_breaches", snapshot: false, higherIsBetter: false },
  ai_cost: { id: "ai_cost", label: "AI cost", help: "What the AI cost in the date range, from the token prices set in Settings › AI. Models without a price aren't included.", unit: "usd", definition: "ai_cost", snapshot: false, higherIsBetter: null },
};

export const BUILDER_METRIC_LIST: BuilderMetric[] = BUILDER_METRIC_IDS.map((id) => BUILDER_METRICS[id]);
