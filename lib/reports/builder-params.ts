// The report builder keeps its whole state in the URL
// (/reports/new?metric=tickets_created&groupBy=category&chart=bar&range=30d...),
// so the preview is rendered on the server from the same address and a
// report in progress can be bookmarked, reloaded or sent to a colleague.
// Filters use the same names as the Reports page.

import { BUILDER_METRIC_IDS } from "@/lib/reports/catalog";
import { CHART_TYPES, INTERVALS, RANGE_PRESETS, type ReportDefinitionInput } from "@/lib/reports/definition";
import { appendFieldFilters, parseFieldFilters, type SearchParams } from "@/lib/reports/params";

const one = (v: string | string[] | undefined): string | undefined => {
  const value = Array.isArray(v) ? v[0] : v;
  return value && value.trim() ? value.trim() : undefined;
};
const pick = <T extends string>(value: string | undefined, allowed: readonly T[]): T | undefined =>
  allowed.includes(value as T) ? (value as T) : undefined;

/** What the builder starts with: tickets created, last 30 days, one number. */
export const DEFAULT_DEFINITION: ReportDefinitionInput = { metric: "tickets_created", chart: "number", range: { preset: "30d" } };

/**
 * Reads a definition from the URL. Unknown values fall back to defaults; the
 * service validates the combination and says what to change.
 */
export function parseBuilderParams(params: SearchParams): ReportDefinitionInput {
  const def: ReportDefinitionInput = {
    metric: pick(one(params.metric), BUILDER_METRIC_IDS) ?? DEFAULT_DEFINITION.metric,
    groupBy: one(params.groupBy) ?? "none",
    over: pick(one(params.over), INTERVALS) ?? "none",
    chart: pick(one(params.chart), CHART_TYPES) ?? (DEFAULT_DEFINITION.chart as "number"),
    // Checked against the allowed values by the service when the report runs.
    filters: parseFieldFilters(params) as ReportDefinitionInput["filters"],
  };
  const preset = pick(one(params.range), RANGE_PRESETS.map((p) => p.value));
  const from = one(params.from);
  const to = one(params.to);
  def.range = preset ? { preset } : from && to ? { from, to } : { preset: "30d" };
  const limit = Number(one(params.limit));
  if (Number.isInteger(limit) && limit > 0) def.limit = limit;
  return def;
}

/** The URL query for a definition (only what differs from the defaults is left out). */
export function builderQuery(def: ReportDefinitionInput): string {
  const q = new URLSearchParams();
  q.set("metric", def.metric);
  if (def.groupBy && def.groupBy !== "none") q.set("groupBy", def.groupBy);
  if (def.over && def.over !== "none") q.set("over", def.over);
  q.set("chart", def.chart ?? "table");
  const range = def.range ?? { preset: "30d" };
  if ("preset" in range) q.set("range", range.preset);
  else {
    q.set("from", range.from);
    q.set("to", range.to);
  }
  if (def.limit && def.limit !== 10) q.set("limit", String(def.limit));
  appendFieldFilters(q, def.filters ?? {});
  return q.toString();
}
