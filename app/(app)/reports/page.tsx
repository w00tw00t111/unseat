// /reports: how the helpdesk is doing. Every number comes from
// lib/services/reports.ts and every definition is in lib/reports/metrics.ts.
//
// Filters live in the URL (lib/reports/params.ts), so a report can be
// bookmarked, and each "Export CSV" link downloads exactly what's on screen.

import { CircleAlert, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { BarList } from "@/components/reports/bar-list";
import { BreakdownTable, type BreakdownTableRow } from "@/components/reports/breakdown-table";
import { CHART_COLORS } from "@/components/reports/chart-colors";
import { GroupBySelect } from "@/components/reports/group-by-select";
import { ReportCard, ExportLink } from "@/components/reports/report-card";
import { ReportFilters } from "@/components/reports/report-filters";
import { StatTile, type Delta } from "@/components/reports/stat-tile";
import { VolumeChart } from "@/components/reports/volume-chart";
import { PRIORITY_LABEL, STATUS_LABEL } from "@/components/tickets/chips";
import { requireStaff } from "@/lib/auth/session";
import { ReportsNav } from "@/components/reports/reports-nav";
import { buttonVariants } from "@/components/ui/button";
import { ValidationFailed } from "@/lib/errors";
import { BUILDER_METRICS, type BuilderMetricId } from "@/lib/reports/catalog";
import { change, previousPeriod } from "@/lib/reports/delta";
import { formatCount, formatDayRange, formatDuration, formatPercent, formatUsd } from "@/lib/reports/format";
import { parseReportParams, reportQuery, type ReportParams } from "@/lib/reports/params";
import * as reports from "@/lib/services/reports";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Reports" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

const BUILT_IN_GROUP_OPTIONS = [
  { value: "status", label: "Status" },
  { value: "priority", label: "Priority" },
  { value: "category", label: "Category" },
  { value: "assignee", label: "Assignee" },
  { value: "channel", label: "Channel" },
  { value: "tag", label: "Tag" },
];

const VALUE_LABELS: Record<string, Record<string, string>> = {
  status: STATUS_LABEL,
  priority: PRIORITY_LABEL,
  channel: { email: "Email", teams: "Teams", slack: "Slack" },
};

function exportHref(p: ReportParams, report: string) {
  return `/reports/export?${reportQuery(p, { report })}`;
}

function formatRange(p: ReportParams) {
  const fmt = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  return `${fmt(p.fromDate)} – ${fmt(p.toDate)} (${p.timeZone.replace(/_/g, " ")})`;
}

/** The inbox, filtered to the open tickets in one breakdown row, when the inbox has that filter. */
function inboxHref(groupBy: string, group: string | null, customFilterKeys: Set<string>): string | null {
  const q = new URLSearchParams({ view: "open" });
  if (groupBy === "status" && group) q.set("status", group);
  else if (groupBy === "priority" && group) q.set("priority", group);
  else if (groupBy === "assignee") q.set("assignee", group ?? "none");
  else if (groupBy.startsWith("custom.") && group && customFilterKeys.has(groupBy.slice(7))) q.set(`cf.${groupBy.slice(7)}`, group);
  else return null;
  return `/tickets?${q}`;
}

const one = (v: unknown) => (Array.isArray(v) ? String(v[0] ?? "") : typeof v === "string" ? v : "");

export default async function ReportsPage({ searchParams }: PageProps<"/reports">) {
  await connection();
  const { actor, user } = await requireStaff();
  const raw = await searchParams;
  // Days start at midnight in the organisation's time zone (Settings).
  const params = parseReportParams(raw, undefined, await reports.reportTimeZone(actor));

  const [allFields, assignees, categories] = await Promise.all([
    reports.listReportFields(actor),
    reports.listReportAssignees(actor),
    reports.listReportCategories(actor),
  ]);
  const activeFields = allFields.filter((f) => !f.archived);
  const filterFields = activeFields.filter((f) => (f.type === "dropdown" || f.type === "multiselect") && f.options.length > 0);
  // A filter on a field that no longer exists is dropped rather than failing the page.
  if (params.filters.custom) {
    const known = new Set(allFields.map((f) => f.key));
    const custom = Object.fromEntries(Object.entries(params.filters.custom).filter(([k]) => known.has(k)));
    params.filters.custom = Object.keys(custom).length ? custom : undefined;
  }
  const groupOptions = [
    ...BUILT_IN_GROUP_OPTIONS,
    ...activeFields.filter((f) => f.type !== "paragraph").map((f) => ({ value: `custom.${f.key}`, label: f.label })),
  ];
  if (!groupOptions.some((o) => o.value === params.groupBy)) params.groupBy = "category";

  const prev = previousPeriod(params.fromDate, params.toDate, params.timeZone);
  let data;
  try {
    const f = params.filters;
    const [overview, volume, backlog, workload, aiCost, breakdown] = await Promise.all([
      reports.overview(actor, f),
      reports.volume(actor, f),
      reports.backlog(actor, f),
      reports.workload(actor, f),
      reports.aiCost(actor, f),
      reports.breakdown(actor, { filters: f, groupBy: params.groupBy }),
    ]);
    // The same filters over the period just before, for the "vs previous" lines.
    const [prevOverview, prevAiCost] = await Promise.all([reports.overview(actor, { ...f, from: prev.from, to: prev.to }), reports.aiCost(actor, { ...f, from: prev.from, to: prev.to })]);
    data = { overview, volume, backlog, workload, aiCost, breakdown, prevOverview, prevAiCost };
  } catch (err) {
    if (!(err instanceof ValidationFailed)) throw err;
    return (
      <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        <ReportsNav isAdmin={user.role === "admin"} />
        <h1 className="mt-4 text-2xl">Reports</h1>
        <div role="alert" className="mt-5 flex items-start gap-2 rounded-xl border bg-card p-4 text-[0.85rem]">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div>
            <p>These filters don&apos;t make a valid report: {Object.values(err.issues ?? {}).join(" ") || err.message}</p>
            <Link href="/reports" className="mt-2 inline-block text-link underline-offset-2 hover:underline">
              Show the last 30 days
            </Link>
          </div>
        </div>
      </div>
    );
  }
  const { overview: o, volume, backlog, workload, aiCost, breakdown, prevOverview: po, prevAiCost } = data;

  const groupValueLabels = VALUE_LABELS[params.groupBy];

  // Each tile's plain-words definition and its change since the previous period.
  const help = (id: BuilderMetricId) => BUILDER_METRICS[id].help;
  const delta = (id: BuilderMetricId, current: number | null, previous: number | null): Delta => {
    const metric = BUILDER_METRICS[id];
    const better = metric.higherIsBetter;
    return { ...change(current, previous, metric.unit), good: better === null ? null : better ? "up" : "down", against: prev.label };
  };
  const emptyInstall = o.created === 0 && o.resolved === 0 && backlog.every((b) => b.count === 0) && po.created === 0;
  const customFilterKeys = new Set(filterFields.map((f) => f.key));
  const breakdownRows: BreakdownTableRow[] = breakdown.rows.map((r) => {
    const sla = r.slaFirstResponse.denominator + r.slaResolution.denominator;
    return {
      key: r.group ?? "(none)",
      label: r.group !== null && groupValueLabels?.[r.group] ? groupValueLabels[r.group] : r.label,
      muted: r.group === null,
      created: r.created,
      open: r.open,
      resolved: r.resolved,
      aiShare: r.resolved ? r.aiResolved / r.resolved : null,
      firstResponse: r.firstResponseMedian,
      resolution: r.resolutionMedian,
      sla: sla ? (r.slaFirstResponse.numerator + r.slaResolution.numerator) / sla : null,
      slaTitle: sla ? `First response ${formatPercent(r.slaFirstResponse.rate)}, resolution ${formatPercent(r.slaResolution.rate)}` : undefined,
      breaches: r.slaBreaches,
      openHref: inboxHref(params.groupBy, r.group, customFilterKeys),
    };
  });

  const keep = [...new URLSearchParams(reportQuery(params)).entries()].filter(([k]) => k !== "groupBy");
  const noSla = o.sla.firstResponse.denominator === 0 && o.sla.resolution.denominator === 0;

  return (
    <div className={cn("mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8", CHART_COLORS)}>
      <ReportsNav isAdmin={user.role === "admin"} />
      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl">Reports</h1>
          <p className="mt-1 text-[0.85rem] text-muted-foreground">{formatRange(params)}</p>
          <p className="mt-0.5 text-[0.75rem] text-muted-foreground">Arrows compare with the {prev.label}, {formatDayRange(prev.fromDate, prev.toDate)}.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ExportLink href={exportHref(params, "overview")} label="Export headline numbers as CSV" />
          <Link href="/reports/new" className={cn(buttonVariants(), "press h-11 sm:h-9")}>
            <Plus aria-hidden />
            New report
          </Link>
        </div>
      </div>

      <div className="mt-5">
        <ReportFilters
          values={{
            range: params.range,
            from: params.fromDate,
            to: params.toDate,
            status: one(raw.status),
            priority: one(raw.priority),
            category: one(raw.category),
            assignee: one(raw.assignee),
            groupBy: params.groupBy,
            custom: Object.fromEntries(filterFields.map((f) => [f.key, one(raw[`cf.${f.key}`])])),
          }}
          fields={filterFields}
          assignees={assignees}
          categories={categories}
        />
      </div>

      {emptyInstall && (
        <div className="mt-5 rounded-xl border border-dashed bg-card px-4 py-5 text-[0.85rem]">
          <p className="font-medium">No tickets yet</p>
          <p className="mt-1 text-muted-foreground">
            These reports fill in as email arrives at your support address. Until then every number is zero, and times show a dash.{" "}
            <Link href="/tickets" className="text-link underline-offset-2 hover:underline">Go to the inbox</Link>
          </p>
        </div>
      )}

      <h2 className="sr-only">Headline numbers</h2>
      <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-3">
        <StatTile
          testId="stat-created"
          label="Tickets created"
          value={formatCount(o.created)}
          help={help("tickets_created")}
          delta={delta("tickets_created", o.created, po.created)}
          detail={`${formatCount(o.resolved)} resolved`}
        />
        <StatTile
          testId="stat-first-response"
          label="First response, median"
          value={formatDuration(o.firstResponse.median)}
          help={help("first_response_median")}
          delta={delta("first_response_median", o.firstResponse.median, po.firstResponse.median)}
          detail={o.firstResponse.n ? `9 in 10 within ${formatDuration(o.firstResponse.p90)} · ${formatCount(o.firstResponse.n)} tickets` : "No replies in this range"}
        />
        <StatTile
          testId="stat-resolution"
          label="Resolution, median"
          value={formatDuration(o.resolution.median)}
          help={help("resolution_median")}
          delta={delta("resolution_median", o.resolution.median, po.resolution.median)}
          detail={o.resolution.n ? `9 in 10 within ${formatDuration(o.resolution.p90)} · ${formatCount(o.resolution.n)} tickets` : "Nothing resolved in this range"}
        />
        <StatTile
          testId="stat-deflection"
          label="Resolved by AI"
          value={formatPercent(o.deflection.rate)}
          help={help("ai_resolved_rate")}
          delta={delta("ai_resolved_rate", o.deflection.rate, po.deflection.rate)}
          detail={o.deflection.denominator ? `${o.deflection.numerator} of ${o.deflection.denominator} resolved` : "Nothing resolved in this range"}
        />
        <StatTile
          testId="stat-reopen"
          label="Reopen rate"
          value={formatPercent(o.reopen.rate)}
          help={help("reopen_rate")}
          delta={delta("reopen_rate", o.reopen.rate, po.reopen.rate)}
          detail={o.reopen.denominator ? `${o.reopen.numerator} of ${o.reopen.denominator} reopened` : "Nothing resolved in this range"}
        />
        <StatTile
          testId="stat-ai-cost"
          label="AI cost"
          value={formatUsd(aiCost.totalUsd)}
          help={help("ai_cost")}
          delta={delta("ai_cost", aiCost.totalUsd, prevAiCost.totalUsd)}
          detail={`${formatCount(aiCost.models.reduce((s, m) => s + m.runs, 0))} AI runs`}
        />
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <StatTile
          testId="stat-sla-first-response"
          label="SLA: first response on time"
          value={noSla ? "No SLA data yet" : formatPercent(o.sla.firstResponse.rate)}
          help={help("sla_first_response_compliance")}
          meter={o.sla.firstResponse.rate}
          delta={noSla ? undefined : delta("sla_first_response_compliance", o.sla.firstResponse.rate, po.sla.firstResponse.rate)}
          detail={o.sla.firstResponse.denominator ? `${o.sla.firstResponse.numerator} of ${o.sla.firstResponse.denominator} tickets with a target` : "Tickets get targets once an SLA policy applies"}
          className={cn(noSla && "[&>p:nth-child(2)]:text-[1.1rem] [&>p:nth-child(2)]:text-muted-foreground")}
        />
        <StatTile
          testId="stat-sla-resolution"
          label="SLA: resolved on time"
          value={noSla ? "No SLA data yet" : formatPercent(o.sla.resolution.rate)}
          help={help("sla_resolution_compliance")}
          meter={o.sla.resolution.rate}
          delta={noSla ? undefined : delta("sla_resolution_compliance", o.sla.resolution.rate, po.sla.resolution.rate)}
          detail={o.sla.resolution.denominator ? `${o.sla.resolution.numerator} of ${o.sla.resolution.denominator} tickets with a target` : "Counted once a ticket is resolved or overdue"}
          className={cn(noSla && "[&>p:nth-child(2)]:text-[1.1rem] [&>p:nth-child(2)]:text-muted-foreground")}
        />
      </div>

      <ReportCard
        className="mt-3"
        title="Volume"
        description={`Tickets created and resolved per ${volume.interval}`}
        exportHref={exportHref(params, "volume")}
        exportLabel="Export volume as CSV"
      >
        <VolumeChart volume={volume} />
      </ReportCard>

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <ReportCard title="Backlog by age" description="Open tickets right now (the date range doesn't apply)" exportHref={exportHref(params, "backlog")} exportLabel="Export backlog as CSV">
          <BarList label="Open tickets by age" items={backlog.map((b) => ({ key: b.key, label: b.label, value: b.count }))} />
        </ReportCard>

        <ReportCard title="Agent workload" description="Open now, and resolved in the date range" exportHref={exportHref(params, "workload")} exportLabel="Export workload as CSV">
          <table className="w-full text-[0.8rem]">
            <thead className="text-left text-muted-foreground">
              <tr className="border-b">
                <th scope="col" className="py-1.5 pr-3 font-medium">Assignee</th>
                <th scope="col" className="py-1.5 pl-3 text-right font-medium">Open</th>
                <th scope="col" className="py-1.5 pl-3 text-right font-medium">Resolved</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {workload.map((w) => (
                <tr key={w.assigneeId ?? "none"}>
                  <th scope="row" className={cn("max-w-0 truncate py-1.5 pr-3 text-left font-normal", w.assigneeId === null && "text-muted-foreground")}>{w.name}</th>
                  <td className="py-1.5 pl-3 text-right tabular-nums">
                    {w.open > 0 ? (
                      <Link href={`/tickets?view=open&assignee=${w.assigneeId ?? "none"}`} className="text-link underline-offset-2 hover:underline" aria-label={`${w.open} open for ${w.name} in the inbox`}>
                        {w.open}
                      </Link>
                    ) : (
                      w.open
                    )}
                  </td>
                  <td className="py-1.5 pl-3 text-right tabular-nums">{w.resolved}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ReportCard>
      </div>

      <ReportCard
        id="breakdown"
        className="mt-3"
        title={`By ${breakdown.groupLabel.toLowerCase()}`}
        description="Every field, built-in or custom, can split the numbers"
        exportHref={exportHref(params, "breakdown")}
        exportLabel="Export breakdown as CSV"
        actions={<GroupBySelect value={params.groupBy} keep={keep} options={groupOptions} />}
      >
        {breakdown.rows.length === 0 ? (
          <p className="py-6 text-center text-[0.85rem] text-muted-foreground">No tickets match these filters.</p>
        ) : (
          <div className="-mx-4 overflow-x-auto px-4 sm:-mx-5 sm:px-5">
            <BreakdownTable groupLabel={breakdown.groupLabel} rows={breakdownRows} />
          </div>
        )}
        <p className="mt-2 text-[0.72rem] text-muted-foreground">Click a heading to sort. Times are medians. A ticket with several tags or multi-select values counts once under each.</p>
      </ReportCard>

      <ReportCard className="mt-3" title="AI cost" description="Tokens and cost per model, priced in Settings › AI" exportHref={exportHref(params, "ai-cost")} exportLabel="Export AI cost as CSV">
        {aiCost.models.length === 0 ? (
          <p className="py-6 text-center text-[0.85rem] text-muted-foreground">No AI runs in this range.</p>
        ) : (
          <div className="-mx-4 overflow-x-auto px-4 sm:-mx-5 sm:px-5">
            <table className="w-full min-w-[34rem] text-[0.8rem]">
              <thead className="text-left text-muted-foreground">
                <tr className="border-b">
                  <th scope="col" className="py-1.5 pr-3 font-medium">Model</th>
                  <th scope="col" className="py-1.5 pl-3 text-right font-medium">Runs</th>
                  <th scope="col" className="py-1.5 pl-3 text-right font-medium">Input tokens</th>
                  <th scope="col" className="py-1.5 pl-3 text-right font-medium">Output tokens</th>
                  <th scope="col" className="py-1.5 pl-3 text-right font-medium">Cost</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {aiCost.models.map((m) => (
                  <tr key={`${m.provider}/${m.model}`}>
                    <th scope="row" className="py-1.5 pr-3 text-left font-normal">
                      <span className="font-mono text-[0.75rem]">{m.model}</span>
                      <span className="ml-1.5 text-muted-foreground">{m.provider}</span>
                    </th>
                    <td className="py-1.5 pl-3 text-right tabular-nums">{formatCount(m.runs)}</td>
                    <td className="py-1.5 pl-3 text-right tabular-nums">{formatCount(m.inputTokens)}</td>
                    <td className="py-1.5 pl-3 text-right tabular-nums">{formatCount(m.outputTokens)}</td>
                    <td className={cn("py-1.5 pl-3 text-right tabular-nums", m.costUsd === null && "text-muted-foreground")}>{formatUsd(m.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t font-medium">
                  <th scope="row" className="py-1.5 pr-3 text-left">Total</th>
                  <td colSpan={3} />
                  <td className="py-1.5 pl-3 text-right tabular-nums">{formatUsd(aiCost.totalUsd)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        {aiCost.unpricedModels.length > 0 && (
          <p className="mt-2 text-[0.75rem] text-muted-foreground">
            No price set for {aiCost.unpricedModels.join(", ")}, so it isn&apos;t in the total. Add one in{" "}
            <Link href="/settings/ai" className="text-link underline-offset-2 hover:underline">Settings › AI</Link>.
          </p>
        )}
      </ReportCard>

      <p className="mt-4 text-[0.75rem] text-muted-foreground">
        Want these numbers in Power BI, Metabase or Excel? Connect a read-only database user to the <code className="font-mono">reporting</code> views (see docs/reporting-views.md).
      </p>
    </div>
  );
}
