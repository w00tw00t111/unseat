// Turns the Reports page URL (?range=30d&priority=high&cf.device_type=laptop...)
// into report filters, and back. The page and the CSV export both use it, so
// an export always matches what's on screen.
//
// Filters live in the URL so a report can be bookmarked or shared, and the
// page works as a plain GET form without JavaScript.

import type { FieldFilters } from "@/lib/reports/sql";
import type { ReportFilters } from "@/lib/services/reports";
import { addDays, dayIn, startOfDay } from "@/lib/reports/time";

export const RANGE_PRESETS = [
  { value: "7d", label: "Last 7 days", days: 7 },
  { value: "30d", label: "Last 30 days", days: 30 },
  { value: "90d", label: "Last 90 days", days: 90 },
] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number]["value"] | "custom";

/** Built-in filters that take one value from the URL. */
const LIST_FILTERS = ["status", "priority", "category", "channel", "team", "runbookKind", "runbookState", "createdVia"] as const;
// Yes/no filters in the URL: ?confidential=yes. "Is runbook task" also takes "any" (tasks and other tickets).
const YES_NO: Record<string, boolean> = { yes: true, no: false };
const DUE_VALUES = ["overdue", "set", "none"] as const;
// The same "cf.<key>" names as the inbox filters.
const CUSTOM_PREFIX = "cf.";

export type ReportParams = {
  range: RangePreset;
  /** YYYY-MM-DD, inclusive, as shown in the date inputs. */
  fromDate: string;
  toDate: string;
  /** The organisation's time zone, where the days start and end. */
  timeZone: string;
  filters: ReportFilters;
  groupBy: string;
  /** Volume per day or per week (?over=); unset lets the range length decide. */
  interval?: "day" | "week";
};

export type SearchParams = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined): string | undefined => {
  const value = Array.isArray(v) ? v[0] : v;
  return value && value.trim() ? value.trim() : undefined;
};
const many = (v: string | string[] | undefined): string[] =>
  (Array.isArray(v) ? v : v ? [v] : []).map((s) => s.trim()).filter(Boolean);

const validDay = (s: string | undefined) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : undefined);

/**
 * Reads the URL. Days are whole days in the organisation's time zone: "Last
 * 30 days" is the 30 days up to and including today. Anything malformed
 * falls back to the default (the service still validates everything it
 * receives).
 */
export function parseReportParams(params: SearchParams, now = Date.now(), timeZone = "UTC"): ReportParams {
  const today = dayIn(timeZone, now);
  let range = (one(params.range) ?? "30d") as RangePreset;
  let fromDate: string;
  let toDate = today;
  const preset = RANGE_PRESETS.find((p) => p.value === range);
  if (preset) {
    fromDate = addDays(today, -(preset.days - 1));
  } else {
    const from = validDay(one(params.from));
    const to = validDay(one(params.to));
    if (from && to && from <= to) {
      range = "custom";
      fromDate = from;
      toDate = to;
    } else {
      range = "30d";
      fromDate = addDays(today, -29);
    }
  }

  const filters: ReportFilters = {
    from: startOfDay(fromDate, timeZone),
    // The end is exclusive: midnight after the last day.
    to: startOfDay(addDays(toDate, 1), timeZone),
  };
  Object.assign(filters, parseFieldFilters(params));

  const over = one(params.over);
  const interval = over === "day" || over === "week" ? over : undefined;
  return { range, fromDate, toDate, timeZone, filters, groupBy: one(params.groupBy) ?? "category", ...(interval && { interval }) };
}

/** The field filters in a URL (?priority=high&assignee=none&cf.device_type=laptop...). */
export function parseFieldFilters(params: SearchParams): FieldFilters {
  const filters: FieldFilters = {};
  for (const key of LIST_FILTERS) {
    const values = many(params[key]);
    if (values.length) (filters as Record<string, unknown>)[key] = values;
  }
  const assignee = many(params.assignee);
  if (assignee.length) filters.assigneeId = assignee;
  const tag = one(params.tag);
  if (tag) filters.tag = tag;
  const task = one(params.task);
  if (task === "any") filters.isRunbookTask = "any";
  else if (task && task in YES_NO) filters.isRunbookTask = YES_NO[task];
  const confidential = one(params.confidential);
  if (confidential && confidential in YES_NO) filters.confidential = YES_NO[confidential];
  const due = one(params.due);
  if (DUE_VALUES.includes(due as (typeof DUE_VALUES)[number])) filters.due = due as (typeof DUE_VALUES)[number];
  // Merged tickets are left out unless ?merged= says otherwise: "any" includes
  // them (Include merged tickets), "yes" counts only them, "no" only the rest.
  const merged = one(params.merged);
  if (merged === "any") filters.includeMerged = true;
  else if (merged && merged in YES_NO) filters.isMerged = YES_NO[merged];
  const custom: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(params)) {
    if (!key.startsWith(CUSTOM_PREFIX)) continue;
    const values = many(value);
    if (values.length) custom[key.slice(CUSTOM_PREFIX.length)] = values.length === 1 ? values[0] : values;
  }
  if (Object.keys(custom).length) filters.custom = custom;
  return filters;
}

/** Writes field filters into a URL query, the same names parseFieldFilters reads. */
export function appendFieldFilters(q: URLSearchParams, f: FieldFilters): void {
  for (const key of LIST_FILTERS) for (const v of (f[key] as string[] | undefined) ?? []) q.append(key, v);
  for (const v of f.assigneeId ?? []) q.append("assignee", v);
  if (f.tag) q.set("tag", f.tag);
  if (f.isRunbookTask !== undefined) q.set("task", f.isRunbookTask === "any" ? "any" : f.isRunbookTask ? "yes" : "no");
  if (f.confidential !== undefined) q.set("confidential", f.confidential ? "yes" : "no");
  if (f.due) q.set("due", f.due);
  if (f.isMerged !== undefined) q.set("merged", f.isMerged ? "yes" : "no");
  else if (f.includeMerged) q.set("merged", "any");
  for (const [key, value] of Object.entries(f.custom ?? {})) {
    for (const v of Array.isArray(value) ? value : [value]) q.append(`${CUSTOM_PREFIX}${key}`, String(v));
  }
}

/** The URL query for a set of params (used for links that keep the current filters). */
export function reportQuery(p: ReportParams, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams();
  q.set("range", p.range);
  if (p.range === "custom") {
    q.set("from", p.fromDate);
    q.set("to", p.toDate);
  }
  appendFieldFilters(q, p.filters);
  q.set("groupBy", p.groupBy);
  if (p.interval) q.set("over", p.interval);
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  return q.toString();
}

/** True when any field filter (not the date range) is set. */
export function hasFieldFilters(f: ReportFilters): boolean {
  return Boolean(
    f.status || f.priority || f.category || f.channel || f.team || f.assigneeId || f.tag || f.custom ||
      f.isRunbookTask !== undefined || f.runbookKind || f.runbookState || f.createdVia || f.confidential !== undefined || f.due ||
      f.isMerged !== undefined || f.includeMerged,
  );
}
