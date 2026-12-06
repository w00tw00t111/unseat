// A one-line summary of a saved report's settings, for lists where running
// every report would be too slow: "Tickets created · bars by category · last 30 days".

import { BUILDER_METRICS } from "@/lib/reports/catalog";
import { RANGE_PRESETS, type ReportDefinitionInput } from "@/lib/reports/definition";

const CHART_WORDS = { number: "number", bar: "bars", line: "line", column: "columns", table: "table" } as const;
const BUILT_IN_GROUPS: Record<string, string> = {
  status: "status",
  priority: "priority",
  category: "category",
  assignee: "assignee",
  team: "department",
  channel: "channel",
  tag: "tag",
};

/** `fieldLabels` maps custom field keys to their labels ("device_type" → "Device type"). */
export function summarizeDefinition(def: ReportDefinitionInput, fieldLabels: Record<string, string> = {}): string {
  const metric = BUILDER_METRICS[def.metric];
  const parts: string[] = [metric?.label ?? def.metric];
  let chart: string = CHART_WORDS[def.chart ?? "table"];
  const groupBy = def.groupBy ?? "none";
  if (groupBy !== "none") {
    const label = groupBy.startsWith("custom.") ? (fieldLabels[groupBy.slice(7)] ?? groupBy.slice(7)) : (BUILT_IN_GROUPS[groupBy] ?? groupBy);
    chart += ` by ${label.toLowerCase()}`;
  }
  if (def.over && def.over !== "none") chart += `, per ${def.over}`;
  parts.push(chart);
  if (!metric?.snapshot) {
    const range = def.range ?? { preset: "30d" };
    parts.push("preset" in range ? (RANGE_PRESETS.find((p) => p.value === range.preset)?.label.toLowerCase() ?? range.preset) : `${range.from} to ${range.to}`);
  }
  const filters = Object.keys(def.filters ?? {}).filter((k) => k !== "custom").length + Object.keys(def.filters?.custom ?? {}).length;
  if (filters) parts.push(filters === 1 ? "1 filter" : `${filters} filters`);
  return parts.join(" · ");
}
