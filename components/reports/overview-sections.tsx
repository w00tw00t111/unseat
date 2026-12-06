// The parts of /reports that read the database, one per card. The page wraps
// each in its own Suspense boundary, so the filters and card frames show at
// once and each card fills in as its numbers arrive, instead of the whole
// page waiting for the slowest query.

import Link from "next/link";
import { cache } from "react";
import { BarList } from "@/components/reports/bar-list";
import { BreakdownTable, type BreakdownTableRow } from "@/components/reports/breakdown-table";
import { MetricHelp } from "@/components/reports/metric-help";
import { StatTile, type Delta } from "@/components/reports/stat-tile";
import { VolumeChart } from "@/components/reports/volume-chart";
import { PRIORITY_LABEL, STATUS_LABEL } from "@/components/tickets/chips";
import { Skeleton } from "@/components/ui/skeleton";
import type { Actor } from "@/lib/auth/actor";
import { BUILDER_METRICS, type BuilderMetricId } from "@/lib/reports/catalog";
import { change, previousPeriod } from "@/lib/reports/delta";
import { formatCount, formatDuration, formatPercent, formatUsd } from "@/lib/reports/format";
import type { ReportParams } from "@/lib/reports/params";
import * as reports from "@/lib/services/reports";
import { cn } from "@/lib/utils";

const VALUE_LABELS: Record<string, Record<string, string>> = {
  status: STATUS_LABEL,
  priority: PRIORITY_LABEL,
  channel: { email: "Email", teams: "Teams", slack: "Slack" },
};

// The headline tiles and the Backlog card both need the backlog; this asks once per request.
const backlogOnce = cache((actor: Actor, filters: string) => reports.backlog(actor, JSON.parse(filters)));

/** The headline numbers, each with its change since the previous period, and the SLA tiles. */
export async function HeadlineSection({ actor, params }: { actor: Actor; params: ReportParams }) {
  const f = params.filters;
  const prev = previousPeriod(params.fromDate, params.toDate, params.timeZone);
  const before = { ...f, from: prev.from, to: prev.to };
  const [o, po, aiCost, prevAiCost, backlog] = await Promise.all([
    reports.overview(actor, f),
    reports.overview(actor, before),
    reports.aiCost(actor, f),
    reports.aiCost(actor, before),
    backlogOnce(actor, JSON.stringify(f)),
  ]);

  const help = (id: BuilderMetricId) => BUILDER_METRICS[id].help;
  const delta = (id: BuilderMetricId, current: number | null, previous: number | null): Delta => {
    const metric = BUILDER_METRICS[id];
    const better = metric.higherIsBetter;
    return { ...change(current, previous, metric.unit), good: better === null ? null : better ? "up" : "down", against: prev.label };
  };
  const emptyInstall = o.created === 0 && o.resolved === 0 && backlog.every((b) => b.count === 0) && po.created === 0;
  const noSla = o.sla.firstResponse.denominator === 0 && o.sla.resolution.denominator === 0;
  const quietValue = "[&>p:nth-child(2)]:text-[1.1rem] [&>p:nth-child(2)]:text-muted-foreground";

  return (
    <>
      {emptyInstall && (
        <div className="mt-5 rounded-xl border border-dashed bg-card px-4 py-5 text-[0.85rem]">
          <p className="font-medium">No tickets yet</p>
          <p className="mt-1 text-muted-foreground">
            These reports fill in as email arrives at your support address. Until then every number is zero, and times show a dash.{" "}
            <Link href="/tickets" className="text-link underline-offset-2 hover:underline">Go to the inbox</Link>
          </p>
        </div>
      )}

      <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-3">
        <StatTile
          testId="stat-created"
          label="Tickets created"
          value={formatCount(o.created)}
          help={help("tickets_created")}
          delta={delta("tickets_created", o.created, po.created)}
          detail={
            <>
              {formatCount(o.resolved)} resolved · <span data-testid="stat-merged">{formatCount(o.merged)} merged</span>
              {o.split > 0 && ` · ${formatCount(o.split)} split`}{" "}
              {/* Merged duplicates sit next to created, so a drop in volume after merging is explained. */}
              <span className="inline-flex align-middle">
                <MetricHelp
                  label="Tickets merged"
                  help={f.includeMerged || f.isMerged ? "Duplicates combined into another ticket. Merged tickets are included above, as the filters ask." : help("tickets_merged")}
                />
              </span>
            </>
          }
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
          className={cn(noSla && quietValue)}
        />
        <StatTile
          testId="stat-sla-resolution"
          label="SLA: resolved on time"
          value={noSla ? "No SLA data yet" : formatPercent(o.sla.resolution.rate)}
          help={help("sla_resolution_compliance")}
          meter={o.sla.resolution.rate}
          delta={noSla ? undefined : delta("sla_resolution_compliance", o.sla.resolution.rate, po.sla.resolution.rate)}
          detail={o.sla.resolution.denominator ? `${o.sla.resolution.numerator} of ${o.sla.resolution.denominator} tickets with a target` : "Counted once a ticket is resolved or overdue"}
          className={cn(noSla && quietValue)}
        />
      </div>
    </>
  );
}

/** Placeholder tiles the same size as the real ones, so nothing jumps when they arrive. */
export function HeadlineSkeleton() {
  const tile = (i: number, tall = false) => (
    <div key={i} className="rounded-xl border bg-card px-4 py-3.5">
      <Skeleton className="h-3.5 w-28" />
      <Skeleton className="mt-2 h-7 w-16" />
      {tall && <Skeleton className="mt-3 h-1.5 w-full" />}
      <Skeleton className="mt-2.5 h-3 w-32" />
      <Skeleton className="mt-2 h-3 w-24" />
    </div>
  );
  return (
    <div aria-busy="true" aria-label="Loading the headline numbers">
      <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-3">{[0, 1, 2, 3, 4, 5].map((i) => tile(i))}</div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">{[6, 7].map((i) => tile(i, true))}</div>
    </div>
  );
}

/** A grey block the height of a card's content while it loads. */
export function CardSkeleton({ height }: { height: string }) {
  return <Skeleton aria-busy="true" aria-label="Loading" className={cn("w-full rounded-lg", height)} />;
}

export async function VolumeBody({ actor, params }: { actor: Actor; params: ReportParams }) {
  const volume = await reports.volume(actor, { ...params.filters, interval: params.interval });
  return (
    <>
      <VolumeChart volume={volume} />
      {params.interval === "day" && volume.interval === "week" && (
        <p className="mt-2 text-[0.75rem] text-muted-foreground">Ranges over 400 days count per week.</p>
      )}
    </>
  );
}

export async function BacklogBody({ actor, params }: { actor: Actor; params: ReportParams }) {
  const [backlog, oldest] = await Promise.all([backlogOnce(actor, JSON.stringify(params.filters)), reports.oldestOpen(actor, params.filters)]);
  return (
    <>
      <BarList label="Open tickets by age" items={backlog.map((b) => ({ key: b.key, label: b.label, value: b.count }))} />
      {oldest && (
        <p data-testid="oldest-open" className="mt-3 border-t pt-2.5 text-[0.8rem] text-muted-foreground">
          Oldest open ticket:{" "}
          <span className="font-medium text-foreground tabular-nums">{formatDuration(oldest.ageSeconds)}</span>{" "}
          <Link href={`/tickets/${oldest.ticketNumber}`} className="text-link tabular-nums underline-offset-2 hover:underline">
            #{oldest.ticketNumber}
          </Link>
        </p>
      )}
    </>
  );
}

export async function WorkloadBody({ actor, params }: { actor: Actor; params: ReportParams }) {
  const workload = await reports.workload(actor, params.filters);
  return (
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
  );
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

export async function BreakdownBody({ actor, params, customFilterKeys }: { actor: Actor; params: ReportParams; customFilterKeys: string[] }) {
  const breakdown = await reports.breakdown(actor, { filters: params.filters, groupBy: params.groupBy });
  if (breakdown.rows.length === 0) return <p className="py-6 text-center text-[0.85rem] text-muted-foreground">No tickets match these filters.</p>;
  const labels = VALUE_LABELS[params.groupBy];
  const keys = new Set(customFilterKeys);
  const rows: BreakdownTableRow[] = breakdown.rows.map((r) => {
    const sla = r.slaFirstResponse.denominator + r.slaResolution.denominator;
    return {
      key: r.group ?? "(none)",
      label: r.group !== null && labels?.[r.group] ? labels[r.group] : r.label,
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
      openHref: inboxHref(params.groupBy, r.group, keys),
    };
  });
  return (
    <div className="-mx-4 overflow-x-auto px-4 sm:-mx-5 sm:px-5">
      <BreakdownTable groupLabel={breakdown.groupLabel} rows={rows} />
      {breakdown.groupNote && <p className="mt-2 text-[0.75rem] text-muted-foreground">{breakdown.groupNote}</p>}
    </div>
  );
}

export async function AiCostBody({ actor, params }: { actor: Actor; params: ReportParams }) {
  const aiCost = await reports.aiCost(actor, params.filters);
  return (
    <>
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
    </>
  );
}
