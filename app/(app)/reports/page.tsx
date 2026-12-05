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
import { CHART_COLORS } from "@/components/reports/chart-colors";
import { GroupBySelect } from "@/components/reports/group-by-select";
import { ReportCard, ExportLink } from "@/components/reports/report-card";
import { ReportFilters } from "@/components/reports/report-filters";
import { StatTile } from "@/components/reports/stat-tile";
import { VolumeChart } from "@/components/reports/volume-chart";
import { PRIORITY_LABEL, STATUS_LABEL } from "@/components/tickets/chips";
import { requireStaff } from "@/lib/auth/session";
import { ReportsNav } from "@/components/reports/reports-nav";
import { buttonVariants } from "@/components/ui/button";
import { ValidationFailed } from "@/lib/errors";
import { formatCount, formatDuration, formatPercent, formatUsd } from "@/lib/reports/format";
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
    data = { overview, volume, backlog, workload, aiCost, breakdown };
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
  const { overview: o, volume, backlog, workload, aiCost, breakdown } = data;

  const keep = [...new URLSearchParams(reportQuery(params)).entries()].filter(([k]) => k !== "groupBy");
  const groupValueLabels = VALUE_LABELS[params.groupBy];
  const noSla = o.sla.firstResponse.denominator === 0 && o.sla.resolution.denominator === 0;

  return (
    <div className={cn("mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8", CHART_COLORS)}>
      <ReportsNav isAdmin={user.role === "admin"} />
      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl">Reports</h1>
          <p className="mt-1 text-[0.85rem] text-muted-foreground">{formatRange(params)}</p>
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

      <h2 className="sr-only">Headline numbers</h2>
      <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatTile testId="stat-created" label="Tickets created" value={formatCount(o.created)} detail={`${formatCount(o.resolved)} resolved`} />
        <StatTile
          testId="stat-first-response"
          label="First response, median"
          value={formatDuration(o.firstResponse.median)}
          detail={o.firstResponse.n ? `p90 ${formatDuration(o.firstResponse.p90)} · n=${o.firstResponse.n}` : "No responses yet"}
        />
        <StatTile
          testId="stat-resolution"
          label="Resolution, median"
          value={formatDuration(o.resolution.median)}
          detail={o.resolution.n ? `p90 ${formatDuration(o.resolution.p90)} · n=${o.resolution.n}` : "Nothing resolved yet"}
        />
        <StatTile
          testId="stat-deflection"
          label="Resolved by AI"
          value={formatPercent(o.deflection.rate)}
          detail={o.deflection.denominator ? `${o.deflection.numerator} of ${o.deflection.denominator} resolved` : "Nothing resolved yet"}
        />
        <StatTile
          testId="stat-reopen"
          label="Reopen rate"
          value={formatPercent(o.reopen.rate)}
          detail={o.reopen.denominator ? `${o.reopen.numerator} of ${o.reopen.denominator} reopened` : "Nothing resolved yet"}
        />
        <StatTile testId="stat-ai-cost" label="AI cost" value={formatUsd(aiCost.totalUsd)} detail={`${formatCount(aiCost.models.reduce((s, m) => s + m.runs, 0))} AI runs`} />
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <StatTile
          testId="stat-sla-first-response"
          label="SLA: first response on time"
          value={noSla ? "No SLA data yet" : formatPercent(o.sla.firstResponse.rate)}
          detail={o.sla.firstResponse.denominator ? `${o.sla.firstResponse.numerator} of ${o.sla.firstResponse.denominator} tickets with a target` : "Tickets get targets once an SLA policy applies"}
          className={cn(noSla && "[&>p:nth-child(2)]:text-[1.1rem] [&>p:nth-child(2)]:text-muted-foreground")}
        />
        <StatTile
          testId="stat-sla-resolution"
          label="SLA: resolved on time"
          value={noSla ? "No SLA data yet" : formatPercent(o.sla.resolution.rate)}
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
                  <td className="py-1.5 pl-3 text-right tabular-nums">{w.open}</td>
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
            <table data-testid="breakdown-table" className="w-full min-w-[46rem] text-[0.8rem]">
              <thead className="text-left text-muted-foreground">
                <tr className="border-b">
                  <th scope="col" className="py-1.5 pr-3 font-medium">{breakdown.groupLabel}</th>
                  <th scope="col" className="py-1.5 pl-3 text-right font-medium">Created</th>
                  <th scope="col" className="py-1.5 pl-3 text-right font-medium">Open</th>
                  <th scope="col" className="py-1.5 pl-3 text-right font-medium">Resolved</th>
                  <th scope="col" className="py-1.5 pl-3 text-right font-medium">By AI</th>
                  <th scope="col" className="py-1.5 pl-3 text-right font-medium">First response</th>
                  <th scope="col" className="py-1.5 pl-3 text-right font-medium">Resolution</th>
                  <th scope="col" className="py-1.5 pl-3 text-right font-medium">SLA on time</th>
                  <th scope="col" className="py-1.5 pl-3 text-right font-medium">Breaches</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {breakdown.rows.map((r) => {
                  const label = r.group !== null && groupValueLabels?.[r.group] ? groupValueLabels[r.group] : r.label;
                  const sla = r.slaFirstResponse.denominator + r.slaResolution.denominator;
                  const slaMet = r.slaFirstResponse.numerator + r.slaResolution.numerator;
                  return (
                    <tr key={r.group ?? "(none)"}>
                      <th scope="row" className={cn("py-1.5 pr-3 text-left font-normal", r.group === null && "text-muted-foreground")}>{label}</th>
                      <td className="py-1.5 pl-3 text-right tabular-nums">{r.created}</td>
                      <td className="py-1.5 pl-3 text-right tabular-nums">{r.open}</td>
                      <td className="py-1.5 pl-3 text-right tabular-nums">{r.resolved}</td>
                      <td className="py-1.5 pl-3 text-right tabular-nums">{r.resolved ? formatPercent(r.aiResolved / r.resolved) : "–"}</td>
                      <td className="py-1.5 pl-3 text-right tabular-nums">{formatDuration(r.firstResponseMedian)}</td>
                      <td className="py-1.5 pl-3 text-right tabular-nums">{formatDuration(r.resolutionMedian)}</td>
                      <td className="py-1.5 pl-3 text-right tabular-nums" title={sla ? `First response ${formatPercent(r.slaFirstResponse.rate)}, resolution ${formatPercent(r.slaResolution.rate)}` : undefined}>
                        {sla ? formatPercent(slaMet / sla) : "–"}
                      </td>
                      <td className={cn("py-1.5 pl-3 text-right tabular-nums", r.slaBreaches > 0 && "font-medium")}>{r.slaBreaches}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-[0.72rem] text-muted-foreground">Times are medians. A ticket with several tags or multi-select values counts once under each.</p>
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
