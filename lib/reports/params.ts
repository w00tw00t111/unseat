// Turns the Reports page URL (?range=30d&priority=high&cf.device_type=laptop...)
// into report filters, and back. The page and the CSV export both use it, so
// an export always matches what's on screen.
//
// Filters live in the URL so a report can be bookmarked or shared, and the
// page works as a plain GET form without JavaScript.

import type { ReportFilters } from "@/lib/services/reports";

export const RANGE_PRESETS = [
  { value: "7d", label: "Last 7 days", days: 7 },
  { value: "30d", label: "Last 30 days", days: 30 },
  { value: "90d", label: "Last 90 days", days: 90 },
] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number]["value"] | "custom";

/** Built-in filters that take one value from the URL. */
const LIST_FILTERS = ["status", "priority", "category", "channel"] as const;
// The same "cf.<key>" names as the inbox filters.
const CUSTOM_PREFIX = "cf.";

export type ReportParams = {
  range: RangePreset;
  /** YYYY-MM-DD, inclusive, as shown in the date inputs. */
  fromDate: string;
  toDate: string;
  filters: ReportFilters;
  groupBy: string;
};

type SearchParams = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined): string | undefined => {
  const value = Array.isArray(v) ? v[0] : v;
  return value && value.trim() ? value.trim() : undefined;
};
const many = (v: string | string[] | undefined): string[] =>
  (Array.isArray(v) ? v : v ? [v] : []).map((s) => s.trim()).filter(Boolean);

const DAY = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const validDay = (s: string | undefined) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : undefined);

/**
 * Reads the URL. Days are whole UTC days: "Last 30 days" is the 30 days up to
 * and including today. Anything malformed falls back to the default (the
 * service still validates everything it receives).
 */
export function parseReportParams(params: SearchParams, now = Date.now()): ReportParams {
  const today = isoDay(now);
  let range = (one(params.range) ?? "30d") as RangePreset;
  let fromDate: string;
  let toDate = today;
  const preset = RANGE_PRESETS.find((p) => p.value === range);
  if (preset) {
    fromDate = isoDay(Date.parse(today) - (preset.days - 1) * DAY);
  } else {
    const from = validDay(one(params.from));
    const to = validDay(one(params.to));
    if (from && to && from <= to) {
      range = "custom";
      fromDate = from;
      toDate = to;
    } else {
      range = "30d";
      fromDate = isoDay(Date.parse(today) - 29 * DAY);
    }
  }

  const filters: ReportFilters = {
    from: `${fromDate}T00:00:00.000Z`,
    // The end is exclusive: midnight after the last day.
    to: new Date(Date.parse(toDate) + DAY).toISOString(),
  };
  for (const key of LIST_FILTERS) {
    const values = many(params[key]);
    if (values.length) (filters as Record<string, unknown>)[key] = values;
  }
  const assignee = many(params.assignee);
  if (assignee.length) filters.assigneeId = assignee;
  const tag = one(params.tag);
  if (tag) filters.tag = tag;
  const custom: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(params)) {
    if (!key.startsWith(CUSTOM_PREFIX)) continue;
    const values = many(value);
    if (values.length) custom[key.slice(CUSTOM_PREFIX.length)] = values.length === 1 ? values[0] : values;
  }
  if (Object.keys(custom).length) filters.custom = custom;

  return { range, fromDate, toDate, filters, groupBy: one(params.groupBy) ?? "category" };
}

/** The URL query for a set of params (used for links that keep the current filters). */
export function reportQuery(p: ReportParams, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams();
  q.set("range", p.range);
  if (p.range === "custom") {
    q.set("from", p.fromDate);
    q.set("to", p.toDate);
  }
  for (const key of LIST_FILTERS) for (const v of (p.filters[key] as string[] | undefined) ?? []) q.append(key, v);
  for (const v of p.filters.assigneeId ?? []) q.append("assignee", v);
  if (p.filters.tag) q.set("tag", p.filters.tag);
  for (const [key, value] of Object.entries(p.filters.custom ?? {})) {
    for (const v of Array.isArray(value) ? value : [value]) q.append(`${CUSTOM_PREFIX}${key}`, String(v));
  }
  q.set("groupBy", p.groupBy);
  for (const [k, v] of Object.entries(extra)) q.set(k, v);
  return q.toString();
}

/** True when any field filter (not the date range) is set. */
export function hasFieldFilters(f: ReportFilters): boolean {
  return Boolean(f.status || f.priority || f.category || f.channel || f.assigneeId || f.tag || f.custom);
}
