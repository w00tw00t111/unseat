// The HR Runbooks section of /reports: four headline numbers for the date
// range, then what's open and what's overdue right now. Every number comes
// from lib/services/reports-runbooks.ts; the help text is the builder's
// (lib/reports/catalog.ts), so the two always describe a number the same way.
//
// The counts link into the inbox, filtered to the same runbooks or tasks.

import Link from "next/link";
import { BarList } from "@/components/reports/bar-list";
import { ReportCard } from "@/components/reports/report-card";
import { StatTile, type Delta } from "@/components/reports/stat-tile";
import { Skeleton } from "@/components/ui/skeleton";
import type { Actor } from "@/lib/auth/actor";
import { BUILDER_METRICS, countOf, type BuilderMetricId } from "@/lib/reports/catalog";
import { change, previousPeriod } from "@/lib/reports/delta";
import { formatCount, formatDuration, formatPercent } from "@/lib/reports/format";
import { reportQuery, type ReportParams } from "@/lib/reports/params";
import { inboxHref, overdueTasksIn, runbooksInState } from "@/lib/reports/runbook-links";
import * as runbookReports from "@/lib/services/reports-runbooks";

const runbooksIn = (state: "requested" | "active") => inboxHref(runbooksInState(state));

export async function RunbookSection({ actor, params }: { actor: Actor; params: ReportParams }) {
  const f = params.filters;
  const prev = previousPeriod(params.fromDate, params.toDate, params.timeZone);
  const [any, o, po, overdue] = await Promise.all([
    runbookReports.hasRunbooks(actor),
    runbookReports.runbookOverview(actor, f),
    runbookReports.runbookOverview(actor, { ...f, from: prev.from, to: prev.to }),
    runbookReports.overdueTasksByDepartment(actor, f),
  ]);

  if (!any) {
    return (
      <div className="mt-3 rounded-xl border border-dashed bg-card px-4 py-5 text-[0.85rem]">
        <p className="font-medium">No runbooks yet</p>
        <p className="mt-1 text-muted-foreground">
          Onboarding and offboarding numbers show up here once a runbook starts.{" "}
          <Link href="/runbooks/new" className="text-link underline-offset-2 hover:underline">
            Start a runbook
          </Link>
        </p>
      </div>
    );
  }

  const help = (id: BuilderMetricId) => BUILDER_METRICS[id].help;
  const delta = (id: BuilderMetricId, current: number | null, previous: number | null): Delta => {
    const metric = BUILDER_METRICS[id];
    const better = metric.higherIsBetter;
    return { ...change(current, previous, metric.unit), good: better === null ? null : better ? "up" : "down", against: prev.label };
  };
  const day1 = o.day1Readiness;
  const exportHref = `/reports/export?${reportQuery(params, { report: "runbooks" })}`;

  return (
    <>
      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          testId="stat-runbooks-started"
          label="Runbooks started"
          value={formatCount(o.started)}
          help={help("runbooks_started")}
          delta={delta("runbooks_started", o.started, po.started)}
          detail={`${formatCount(o.completed)} completed`}
        />
        <StatTile
          testId="stat-runbook-ready"
          label="Time to ready, median"
          value={formatDuration(o.timeToReady.median)}
          help={help("runbook_ready_median")}
          delta={delta("runbook_ready_median", o.timeToReady.median, po.timeToReady.median)}
          detail={o.timeToReady.n ? `${countOf(o.timeToReady.n, "runbook")} ready` : "No onboarding ready in this range"}
        />
        <StatTile
          testId="stat-runbook-day1"
          label="Day-1 readiness"
          value={formatPercent(day1.rate)}
          help={help("runbook_day1_ready_rate")}
          meter={day1.rate}
          delta={day1.denominator ? delta("runbook_day1_ready_rate", day1.rate, po.day1Readiness.rate) : undefined}
          detail={day1.denominator ? `${day1.numerator} of ${day1.denominator} ready before day 1` : "No start dates in this range"}
        />
        <StatTile
          testId="stat-runbook-access"
          label="Access removed, median"
          value={formatDuration(o.accessRemoval.median)}
          help={help("runbook_access_removed_median")}
          delta={delta("runbook_access_removed_median", o.accessRemoval.median, po.accessRemoval.median)}
          detail={o.accessRemoval.n ? `after the cut-off · ${countOf(o.accessRemoval.n, "runbook")}` : "No cut-offs in this range"}
        />
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <ReportCard title="Open runbooks" description="Requested or in progress right now (the date range doesn't apply)" exportHref={exportHref} exportLabel="Export runbook numbers as CSV">
          <BarList
            label="Open runbooks by state"
            items={[
              { key: "requested", label: "Requested", value: o.open.requested, href: runbooksIn("requested"), hrefLabel: `${o.open.requested} requested runbooks in the inbox` },
              { key: "active", label: "Active", value: o.open.active, href: runbooksIn("active"), hrefLabel: `${o.open.active} active runbooks in the inbox` },
            ]}
          />
          <p className="mt-3 border-t pt-2.5 text-[0.75rem] text-muted-foreground">Requested runbooks came from the HR intake form and wait for an agent to start them.</p>
        </ReportCard>

        <ReportCard title="Overdue tasks by department" description="Runbook tasks past their due time and not done, right now">
          {overdue.length === 0 ? (
            <p className="py-6 text-center text-[0.85rem] text-muted-foreground">No overdue runbook tasks.</p>
          ) : (
            <>
              <BarList
                label="Overdue runbook tasks by department"
                labelWidth="minmax(6.5rem,12rem)"
                items={overdue.map((r) => ({
                  key: r.teamId ?? "none",
                  label: r.label,
                  value: r.count,
                  href: inboxHref(overdueTasksIn(r.teamId)),
                  hrefLabel: `${r.count} overdue tasks in ${r.label} in the inbox`,
                }))}
              />
              <p className="mt-3 border-t pt-2.5 text-[0.75rem] text-muted-foreground">
                A task counts under its department and each department above it.
              </p>
            </>
          )}
        </ReportCard>
      </div>
    </>
  );
}

/** Placeholder tiles and cards the same size as the real ones, so nothing jumps when they arrive. */
export function RunbookSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading the runbook numbers">
      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="rounded-xl border bg-card px-4 py-3.5">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="mt-2 h-7 w-16" />
            <Skeleton className="mt-2.5 h-3 w-32" />
            <Skeleton className="mt-2 h-3 w-24" />
          </div>
        ))}
      </div>
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <Skeleton className="h-40 w-full rounded-xl" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    </div>
  );
}
