// /reports: how the helpdesk is doing. Every number comes from
// lib/services/reports.ts and every definition is in lib/reports/metrics.ts.
//
// Filters live in the URL (lib/reports/params.ts), so a report can be
// bookmarked, and each "Export CSV" link downloads exactly what's on screen.
//
// Each card loads on its own (components/reports/overview-sections.tsx), so
// the page shows at once and the numbers stream in.

import { CircleAlert, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { CHART_COLORS } from "@/components/reports/chart-colors";
import { GroupBySelect } from "@/components/reports/group-by-select";
import {
  AiCostBody,
  BacklogBody,
  BreakdownBody,
  CardSkeleton,
  HeadlineSection,
  HeadlineSkeleton,
  VolumeBody,
  WorkloadBody,
} from "@/components/reports/overview-sections";
import { ReportCard, ExportLink } from "@/components/reports/report-card";
import { ReportFilters } from "@/components/reports/report-filters";
import { RunbookSection, RunbookSkeleton } from "@/components/reports/runbook-sections";
import { ReportsNav } from "@/components/reports/reports-nav";
import { buttonVariants } from "@/components/ui/button";
import { requireStaff } from "@/lib/auth/session";
import { previousPeriod } from "@/lib/reports/delta";
import { formatDayRange } from "@/lib/reports/format";
import { parseReportParams, reportQuery, type ReportParams } from "@/lib/reports/params";
import { BUILT_IN_GROUP_OPTIONS } from "@/lib/reports/group-options";
import { chainOptions } from "@/lib/reports/sql";
import * as reports from "@/lib/services/reports";
import { cn } from "@/lib/utils";
import { BUILTIN_FIELDS } from "@/lib/workflows/conditions";

export const metadata: Metadata = { title: "Reports" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;



function exportHref(p: ReportParams, report: string) {
  return `/reports/export?${reportQuery(p, { report })}`;
}

function formatRange(p: ReportParams) {
  const fmt = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  return `${fmt(p.fromDate)} – ${fmt(p.toDate)} (${p.timeZone.replace(/_/g, " ")})`;
}

/** Per day or per week for the Volume chart: two links, so it works without JavaScript and lands in the URL. */
function IntervalToggle({ params, current }: { params: ReportParams; current: "day" | "week" }) {
  return (
    <div role="group" aria-label="Count per" className="inline-flex h-11 items-center rounded-lg border bg-secondary/50 p-0.5 sm:h-8">
      {(["day", "week"] as const).map((interval) => (
        <Link
          key={interval}
          href={`/reports?${reportQuery({ ...params, interval })}#volume`}
          scroll={false}
          aria-current={current === interval ? "true" : undefined}
          className={cn(
            "press inline-flex h-full items-center rounded-md px-3 text-[0.78rem] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring",
            current === interval ? "bg-card font-medium text-foreground shadow-xs ring-1 ring-border" : "[@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
          )}
        >
          {interval === "day" ? "Day" : "Week"}
        </Link>
      ))}
    </div>
  );
}

const one = (v: unknown) => (Array.isArray(v) ? String(v[0] ?? "") : typeof v === "string" ? v : "");

export default async function ReportsPage({ searchParams }: PageProps<"/reports">) {
  await connection();
  const { actor, user } = await requireStaff();
  const raw = await searchParams;
  // Days start at midnight in the organisation's time zone (Settings).
  const params = parseReportParams(raw, undefined, await reports.reportTimeZone(actor));

  const [allFields, assignees, categories, teams] = await Promise.all([
    reports.listReportFields(actor),
    reports.listReportAssignees(actor),
    reports.listReportCategories(actor),
    reports.listReportTeams(actor),
  ]);
  const activeFields = allFields.filter((f) => !f.archived);
  const filterFields = activeFields
    .filter((f) => (f.type === "dropdown" || f.type === "multiselect") && f.options.length > 0)
    // A dependent field's options read "Toyota › Corolla", so two "Blue"s under different models can be told apart.
    .map((f) => ({ ...f, options: chainOptions(f, allFields) }));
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
  // Checked here once, so a bad range shows one clear message instead of every card failing.
  const valid = reports.ReportFiltersInput.safeParse(params.filters);
  if (!valid.success) {
    return (
      <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        <ReportsNav isAdmin={user.role === "admin"} />
        <h1 className="mt-4 text-2xl">Reports</h1>
        <div role="alert" className="mt-5 flex items-start gap-2 rounded-xl border bg-card p-4 text-[0.85rem]">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div>
            <p>These filters don&apos;t make a valid report: {valid.error.issues.map((i) => i.message).join(" ")}</p>
            <Link href="/reports" className="mt-2 inline-block text-link underline-offset-2 hover:underline">
              Show the last 30 days
            </Link>
          </div>
        </div>
      </div>
    );
  }
  const keep = [...new URLSearchParams(reportQuery(params)).entries()].filter(([k]) => k !== "groupBy");
  const groupLabel = groupOptions.find((o) => o.value === params.groupBy)?.label ?? "Category";
  const customFilterKeys = filterFields.map((f) => f.key);
  // The same rule as reports.volume: weeks past 62 days unless asked, and never days past 400.
  const interval = params.interval === "week" || prev.days > 400 ? "week" : params.interval === "day" ? "day" : prev.days > 62 ? "week" : "day";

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
            team: one(raw.team),
            groupBy: params.groupBy,
            custom: Object.fromEntries(filterFields.map((f) => [f.key, one(raw[`cf.${f.key}`])])),
            more: {
              createdVia: one(raw.createdVia),
              confidential: one(raw.confidential),
              runbookKind: one(raw.runbookKind),
              runbookState: one(raw.runbookState),
              task: one(raw.task),
              due: one(raw.due),
              merged: one(raw.merged),
            },
          }}
          origins={BUILTIN_FIELDS.find((f) => f.field === "created_via")?.options ?? []}
          fields={filterFields}
          assignees={assignees}
          categories={categories}
          teams={teams}
        />
      </div>

      <h2 className="sr-only">Headline numbers</h2>
      <Suspense fallback={<HeadlineSkeleton />}>
        <HeadlineSection actor={actor} params={params} />
      </Suspense>

      <ReportCard
        id="volume"
        className="mt-3"
        title="Volume"
        description={`Tickets created and resolved per ${interval}`}
        actions={<IntervalToggle params={params} current={interval} />}
        exportHref={exportHref(params, "volume")}
        exportLabel="Export volume as CSV"
      >
        <Suspense fallback={<CardSkeleton height="h-[17rem]" />}>
          <VolumeBody actor={actor} params={params} />
        </Suspense>
      </ReportCard>

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <ReportCard title="Backlog by age" description="Open tickets right now (the date range doesn't apply)" exportHref={exportHref(params, "backlog")} exportLabel="Export backlog as CSV">
          <Suspense fallback={<CardSkeleton height="h-28" />}>
            <BacklogBody actor={actor} params={params} />
          </Suspense>
        </ReportCard>

        <ReportCard title="Agent workload" description="Open now, and resolved in the date range" exportHref={exportHref(params, "workload")} exportLabel="Export workload as CSV">
          <Suspense fallback={<CardSkeleton height="h-28" />}>
            <WorkloadBody actor={actor} params={params} />
          </Suspense>
        </ReportCard>
      </div>

      <ReportCard
        id="breakdown"
        className="mt-3"
        title={`By ${groupLabel.toLowerCase()}`}
        description="Every field, built-in or custom, can split the numbers"
        exportHref={exportHref(params, "breakdown")}
        exportLabel="Export breakdown as CSV"
        actions={<GroupBySelect value={params.groupBy} keep={keep} options={groupOptions} />}
      >
        <Suspense fallback={<CardSkeleton height="h-40" />}>
          <BreakdownBody actor={actor} params={params} customFilterKeys={customFilterKeys} />
        </Suspense>
        <p className="mt-2 text-[0.72rem] text-muted-foreground">Click a heading to sort. Times are medians. A ticket with several tags or multi-select values counts once under each.</p>
      </ReportCard>

      <ReportCard className="mt-3" title="AI cost" description="Tokens and cost per model, priced in Settings › AI" exportHref={exportHref(params, "ai-cost")} exportLabel="Export AI cost as CSV">
        <Suspense fallback={<CardSkeleton height="h-24" />}>
          <AiCostBody actor={actor} params={params} />
        </Suspense>
      </ReportCard>

      <section id="runbooks" aria-labelledby="runbooks-title" className="mt-8">
        <h2 id="runbooks-title" className="text-[1.05rem] font-semibold tracking-tight">
          HR Runbooks
        </h2>
        <p className="mt-0.5 text-[0.78rem] text-muted-foreground">Onboarding and offboarding, counted per runbook. The filters above apply to each runbook&apos;s own ticket.</p>
        <Suspense fallback={<RunbookSkeleton />}>
          <RunbookSection actor={actor} params={params} />
        </Suspense>
      </section>

      <p className="mt-4 text-[0.75rem] text-muted-foreground">
        Want these numbers in Power BI, Metabase or Excel? Connect a read-only database user to the <code className="font-mono">reporting</code> views (see docs/reporting-views.md).
      </p>
    </div>
  );
}
