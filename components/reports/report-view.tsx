// Draws one report result as the chart its definition asks for: a single
// number, ranked bars, a line or column chart over time, or a table. Used by
// the builder preview, saved reports and dashboard tiles, so a report looks
// the same everywhere.

import { ColumnChart } from "@/components/reports/charts/column-chart";
import { LineChart, SeriesTable } from "@/components/reports/charts/line-chart";
import { RankedBars } from "@/components/reports/charts/ranked-bars";
import { countOf } from "@/lib/reports/catalog";
import { formatCount, formatValue } from "@/lib/reports/format";
import { OTHER_GROUP } from "@/lib/reports/groups";
import type { RunReportResult } from "@/lib/services/reports";
import { cn } from "@/lib/utils";

/** "First response time (median) by category, per week" */
export function describeReport(r: RunReportResult): string {
  const by = r.groupLabel ? ` by ${r.groupLabel.toLowerCase()}` : "";
  const per = r.interval ? `, per ${r.interval}` : "";
  return `${r.metric.label}${by}${per}`;
}

const isRateOrTime = (r: RunReportResult) => r.metric.unit === "percent" || r.metric.unit === "duration";

export function ReportView({ result, size = "regular" }: { result: RunReportResult; size?: "regular" | "compact" }) {
  const chart = result.definition.chart;
  const label = describeReport(result);
  const unit = result.metric.unit;

  if (result.kind === "single") {
    const empty = result.total.value === null;
    return (
      <div className="py-2" data-testid="report-number">
        <p className={cn("leading-none font-semibold tracking-tight", size === "compact" ? "text-[2.25rem]" : "text-[3.5rem]", empty && "text-muted-foreground")}>
          {formatValue(unit, result.total.value)}
        </p>
        <p className="mt-2 text-[0.8rem] text-muted-foreground">
          {empty
            ? "Nothing to measure in this range yet."
            : isRateOrTime(result)
              ? `Based on ${countOf(result.total.n, result.metric.noun)}`
              : result.metric.snapshot
                ? "Right now (the date range doesn't apply)"
                : null}
        </p>
      </div>
    );
  }

  if (result.kind === "grouped") {
    if (result.groups.length === 0) return <Empty result={result} />;
    if (chart === "table") return <GroupTable result={result} />;
    return (
      <>
        <RankedBars groups={result.groups} unit={unit} label={label} noun={result.metric.noun} />
        {result.groupNote && <p className="mt-2 text-[0.75rem] text-muted-foreground">{result.groupNote}</p>}
      </>
    );
  }

  // Over time.
  const data = { series: result.series, points: result.points, unit, interval: result.interval! };
  const nothing = result.points.every((p) => p.cells.every((c) => c.value === null || c.value === 0));
  if (nothing) return <Empty result={result} />;
  if (chart === "table") return <SeriesTable data={data} open />;
  if (chart === "column") return <ColumnChart data={data} label={label} />;
  return <LineChart data={data} label={label} />;
}

function Empty({ result }: { result: RunReportResult }) {
  return <p className="py-8 text-center text-[0.85rem] text-muted-foreground">No {result.metric.noun}s match this report in the date range.</p>;
}

function GroupTable({ result }: { result: RunReportResult }) {
  const showN = isRateOrTime(result);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[0.8rem]">
        <thead className="text-left text-muted-foreground">
          <tr className="border-b">
            <th scope="col" className="py-1.5 pr-3 font-medium">{result.groupLabel}</th>
            <th scope="col" className="py-1.5 pl-3 text-right font-medium">{result.metric.label}</th>
            {showN && <th scope="col" className="py-1.5 pl-3 text-right font-medium">{result.metric.noun === "ticket" ? "Tickets" : result.metric.noun === "task" ? "Tasks" : "Runbooks"}</th>}
          </tr>
        </thead>
        <tbody className="divide-y">
          {result.groups.map((g) => (
            <tr key={g.key ?? "(none)"}>
              <th scope="row" className={cn("py-1.5 pr-3 text-left font-normal", (g.key === null || g.key === OTHER_GROUP) && "text-muted-foreground")}>
                {g.label}
              </th>
              <td className="py-1.5 pl-3 text-right tabular-nums">{formatValue(result.metric.unit, g.value)}</td>
              {showN && <td className="py-1.5 pl-3 text-right text-muted-foreground tabular-nums">{formatCount(g.n)}</td>}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t font-medium">
            <th scope="row" className="py-1.5 pr-3 text-left">All {result.metric.noun}s</th>
            <td className="py-1.5 pl-3 text-right tabular-nums">{formatValue(result.metric.unit, result.total.value)}</td>
            {showN && <td className="py-1.5 pl-3 text-right tabular-nums">{formatCount(result.total.n)}</td>}
          </tr>
        </tfoot>
      </table>
      {result.groupNote && <p className="mt-2 text-[0.75rem] text-muted-foreground">{result.groupNote}</p>}
    </div>
  );
}
