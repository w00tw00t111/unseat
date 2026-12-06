// What a saved report is: a metric, how to split it (by a field, over time,
// or both), which tickets count, the date range and how to draw it.
//
// The same schema validates the builder form, saved reports in the database
// and (in v1.5) the REST API and MCP tool, so a report can't be saved in a
// shape the service can't run.

import { z } from "zod";
import { CHANNELS, RUNBOOK_KINDS, RUNBOOK_STATES, TICKET_ORIGINS, TICKET_PRIORITIES, TICKET_STATUSES } from "@/lib/db/schema/enums";
import { BUILDER_METRICS, BUILDER_METRIC_IDS } from "@/lib/reports/catalog";
import { addDays, dayIn, startOfDay } from "@/lib/reports/time";

const CustomFilterValue = z.union([z.string(), z.array(z.string()).min(1), z.number(), z.boolean()]);

/** Which tickets count: any field, built-in or custom (Rule 7). The date range is separate. */
export const FieldFiltersInput = z.object({
  status: z.array(z.enum(TICKET_STATUSES)).optional(),
  priority: z.array(z.enum(TICKET_PRIORITIES)).optional(),
  category: z.array(z.string().max(100)).optional(),
  /** User ids; "none" means unassigned. */
  assigneeId: z.array(z.union([z.string().uuid(), z.literal("none")])).optional(),
  channel: z.array(z.enum(CHANNELS)).optional(),
  /** Department ids, sub-departments included; "none" means no department. */
  team: z.array(z.union([z.string().uuid(), z.literal("none")])).max(50).optional(),
  tag: z.string().max(50).optional(),
  /** Any custom field by key. A list means "any of". */
  custom: z.record(z.string(), CustomFilterValue).optional(),
  /** Runbook task tickets are left out by default: true counts only tasks, "any" counts both. */
  isRunbookTask: z.union([z.boolean(), z.literal("any")]).optional(),
  runbookKind: z.array(z.enum(RUNBOOK_KINDS)).optional(),
  runbookState: z.array(z.enum(RUNBOOK_STATES)).optional(),
  createdVia: z.array(z.enum(TICKET_ORIGINS)).optional(),
  confidential: z.boolean().optional(),
  /** A task's due time: past due and still open, set, or not set. */
  due: z.enum(["overdue", "set", "none"]).optional(),
  /** Count merged tickets (duplicates) too; off by default, so they don't inflate volume. */
  includeMerged: z.boolean().optional(),
  /** Only merged tickets (true) or only tickets that aren't (false). */
  isMerged: z.boolean().optional(),
});

export const RANGE_PRESETS = [
  { value: "today", label: "Today" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "365d", label: "Last 12 months" },
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
] as const;
export type RangePresetValue = (typeof RANGE_PRESETS)[number]["value"];

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

export const RangeInput = z.union([
  z.object({ preset: z.enum(RANGE_PRESETS.map((p) => p.value) as [RangePresetValue, ...RangePresetValue[]]) }),
  z
    .object({ from: Day, to: Day })
    .refine((r) => r.from <= r.to, { message: "The start date must be on or before the end date", path: ["from"] })
    .refine((r) => Date.parse(r.to) - Date.parse(r.from) <= 730 * 86_400_000, { message: "Pick a range of two years or less", path: ["to"] }),
]);
export type RangeInput = z.infer<typeof RangeInput>;

export const INTERVALS = ["none", "day", "week", "month"] as const;
export const CHART_TYPES = ["number", "bar", "line", "column", "table"] as const;
export type ChartType = (typeof CHART_TYPES)[number];

/** A line chart shows at most this many groups; the rest fold into "Other". */
export const MAX_LINE_SERIES = 4;
/** The most points a chart over time draws (a daily chart over more than ~3 months is a smudge). */
export const MAX_POINTS = 120;

export const ReportDefinition = z
  .object({
    v: z.literal(1).default(1),
    metric: z.enum(BUILDER_METRIC_IDS),
    /** "none", a built-in field, or "custom.<key>". Checked against the fields when the report runs. */
    groupBy: z.string().min(1).max(120).default("none"),
    over: z.enum(INTERVALS).default("none"),
    chart: z.enum(CHART_TYPES).default("table"),
    range: RangeInput.default({ preset: "30d" }),
    filters: FieldFiltersInput.default({}),
    /** How many groups to show before folding the rest into "Other". */
    limit: z.number().int().min(3).max(50).default(10),
  })
  .superRefine((d, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    const grouped = d.groupBy !== "none";
    const overTime = d.over !== "none";
    if (BUILDER_METRICS[d.metric].snapshot && overTime) issue("over", "This metric is a snapshot of right now, so it can't be shown over time");
    if (d.chart === "number" && (grouped || overTime)) issue("chart", "A single number can't be split; use a bar, line or table");
    if (d.chart === "bar" && !grouped) issue("groupBy", "A bar chart needs a field to group by");
    if (d.chart === "bar" && overTime) issue("chart", "Use a line or column chart to show change over time");
    if ((d.chart === "line" || d.chart === "column") && !overTime) issue("over", "Pick day, week or month for a chart over time");
    if (d.chart === "column" && grouped) issue("chart", "A column chart shows one series; use a line chart to compare groups over time");
  });
export type ReportDefinition = z.infer<typeof ReportDefinition>;
export type ReportDefinitionInput = z.input<typeof ReportDefinition>;

/** The instants a range covers, [from, to), in the org time zone, plus the days for display. */
export function resolveRange(range: RangeInput, timeZone: string, now = Date.now()): { from: string; to: string; fromDay: string; toDay: string } {
  const today = dayIn(timeZone, now);
  let fromDay: string;
  let toDay = today;
  if ("preset" in range) {
    switch (range.preset) {
      case "today":
        fromDay = today;
        break;
      case "7d":
        fromDay = addDays(today, -6);
        break;
      case "30d":
        fromDay = addDays(today, -29);
        break;
      case "90d":
        fromDay = addDays(today, -89);
        break;
      case "365d":
        fromDay = addDays(today, -364);
        break;
      case "this_month":
        fromDay = `${today.slice(0, 7)}-01`;
        break;
      case "last_month": {
        const firstOfThis = `${today.slice(0, 7)}-01`;
        toDay = addDays(firstOfThis, -1);
        fromDay = `${toDay.slice(0, 7)}-01`;
        break;
      }
    }
  } else {
    fromDay = range.from;
    toDay = range.to;
  }
  // The end is exclusive: midnight after the last day.
  return { from: startOfDay(fromDay, timeZone), to: startOfDay(addDays(toDay, 1), timeZone), fromDay, toDay };
}

/** How many buckets a chart over time would draw, roughly. */
export function pointCount(fromDay: string, toDay: string, over: (typeof INTERVALS)[number]): number {
  const days = (Date.parse(toDay) - Date.parse(fromDay)) / 86_400_000 + 1;
  if (over === "day") return days;
  if (over === "week") return Math.ceil(days / 7) + 1;
  if (over === "month") return Math.ceil(days / 28) + 1;
  return 1;
}
