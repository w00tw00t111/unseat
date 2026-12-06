// Keeps the builder's choices compatible with each other. When someone
// picks a chart that needs a group, or splits a single number by a field,
// the builder adjusts the other settings instead of showing an error: the
// same rules ReportDefinition enforces, applied in the friendliest direction.

import { BUILDER_METRICS } from "@/lib/reports/catalog";
import type { ChartType, ReportDefinitionInput } from "@/lib/reports/definition";

type Def = ReportDefinitionInput;

/** The group a bar chart falls back to when none is picked: the split that answers the metric's usual question. */
export function defaultGroupFor(metric: Def["metric"]): string {
  if (metric === "runbooks_open") return "runbook_state";
  if (metric === "runbook_tasks_overdue") return "team";
  if (metric.startsWith("runbook")) return "runbook_kind";
  return "category";
}

/** Adjusts a definition after one setting changed, so it stays valid. */
export function reconcile(def: Def, changed: "metric" | "chart" | "groupBy" | "over"): Def {
  const next: Def = { ...def };
  const snapshot = BUILDER_METRICS[next.metric].snapshot;
  let grouped = (next.groupBy ?? "none") !== "none";
  let overTime = (next.over ?? "none") !== "none";

  // A snapshot of right now has no history to draw.
  if (snapshot && overTime) {
    next.over = "none";
    overTime = false;
    if (next.chart === "line" || next.chart === "column") next.chart = grouped ? "bar" : "number";
  }

  if (changed === "chart") {
    const chart = next.chart as ChartType;
    if (chart === "number") {
      next.groupBy = "none";
      next.over = "none";
    } else if (chart === "bar") {
      if (!grouped) next.groupBy = defaultGroupFor(next.metric);
      next.over = "none";
    } else if (chart === "line" || chart === "column") {
      if (snapshot) {
        next.chart = grouped ? "bar" : "number";
        next.over = "none";
      } else {
        if (!overTime) next.over = "day";
        if (chart === "column") next.groupBy = "none";
      }
    }
    return next;
  }

  // A split was added or removed: pick the chart that shows it.
  grouped = (next.groupBy ?? "none") !== "none";
  overTime = (next.over ?? "none") !== "none";
  const chart = next.chart ?? "table";
  if (chart === "table") return next;
  if (overTime) next.chart = grouped ? "line" : chart === "line" ? "line" : "column";
  else next.chart = grouped ? "bar" : "number";
  return next;
}
