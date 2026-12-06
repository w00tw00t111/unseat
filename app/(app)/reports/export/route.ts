// GET /reports/export?report=<name>&<the page's filters>: any report as CSV.
//
// It reads the same URL parameters as the Reports page (lib/reports/params.ts),
// so "Export CSV" downloads exactly what's on screen. The services check the
// reports.read permission, the same check the page relies on: signed out is
// 401, signed in without the permission is 403.

import { connection, type NextRequest } from "next/server";
import { getCurrentActor } from "@/lib/auth/session";
import { toHttpError } from "@/lib/errors";
import { toCsv } from "@/lib/reports/csv";
import { hours } from "@/lib/reports/format";
import { parseReportParams } from "@/lib/reports/params";
import * as reports from "@/lib/services/reports";
import * as runbookReports from "@/lib/services/reports-runbooks";

const REPORTS = ["overview", "volume", "backlog", "workload", "ai-cost", "breakdown", "runbooks"] as const;
type ReportName = (typeof REPORTS)[number];

type Table = { header: string[]; rows: (string | number | null)[][] };

async function build(name: ReportName, actor: NonNullable<Awaited<ReturnType<typeof getCurrentActor>>>, params: ReturnType<typeof parseReportParams>): Promise<Table> {
  const f = params.filters;
  switch (name) {
    case "overview": {
      const o = await reports.overview(actor, f);
      return {
        header: ["metric", "value", "numerator", "denominator"],
        rows: [
          ["tickets_created", o.created, null, null],
          ["tickets_resolved", o.resolved, null, null],
          ["first_response_median_hours", hours(o.firstResponse.median), null, o.firstResponse.n],
          ["first_response_p90_hours", hours(o.firstResponse.p90), null, o.firstResponse.n],
          ["resolution_median_hours", hours(o.resolution.median), null, o.resolution.n],
          ["resolution_p90_hours", hours(o.resolution.p90), null, o.resolution.n],
          ["ai_resolved_rate", o.deflection.rate, o.deflection.numerator, o.deflection.denominator],
          ["reopen_rate", o.reopen.rate, o.reopen.numerator, o.reopen.denominator],
          ["sla_first_response_compliance", o.sla.firstResponse.rate, o.sla.firstResponse.numerator, o.sla.firstResponse.denominator],
          ["sla_resolution_compliance", o.sla.resolution.rate, o.sla.resolution.numerator, o.sla.resolution.denominator],
          // Added in v1.3 at the end, so scripts reading rows by position keep working.
          ["tickets_merged", o.merged, null, null],
          ["tickets_split", o.split, null, null],
        ],
      };
    }
    case "volume": {
      const v = await reports.volume(actor, { ...f, interval: params.interval });
      return { header: [v.interval === "week" ? "week_starting" : "day", "created", "resolved"], rows: v.points.map((p) => [p.bucket, p.created, p.resolved]) };
    }
    case "backlog": {
      const b = await reports.backlog(actor, f);
      return { header: ["age", "open_tickets"], rows: b.map((x) => [x.label, x.count]) };
    }
    case "workload": {
      const w = await reports.workload(actor, f);
      return { header: ["assignee", "open_now", "resolved_in_range"], rows: w.map((x) => [x.name, x.open, x.resolved]) };
    }
    case "ai-cost": {
      const c = await reports.aiCost(actor, f);
      return {
        header: ["provider", "model", "runs", "input_tokens", "output_tokens", "cost_usd"],
        rows: c.models.map((m) => [m.provider, m.model, m.runs, m.inputTokens, m.outputTokens, m.costUsd === null ? null : Number(m.costUsd.toFixed(6))]),
      };
    }
    case "runbooks": {
      // The Runbooks section: the headline numbers, then overdue tasks per department.
      const [o, overdue] = await Promise.all([runbookReports.runbookOverview(actor, f), runbookReports.overdueTasksByDepartment(actor, f)]);
      return {
        header: ["metric", "value", "numerator", "denominator"],
        rows: [
          ["runbooks_started", o.started, null, null],
          ["runbooks_completed", o.completed, null, null],
          ["time_to_ready_median_hours", hours(o.timeToReady.median), null, o.timeToReady.n],
          ["day1_readiness_rate", o.day1Readiness.rate, o.day1Readiness.numerator, o.day1Readiness.denominator],
          ["access_removed_median_hours", hours(o.accessRemoval.median), null, o.accessRemoval.n],
          ["open_requested_now", o.open.requested, null, null],
          ["open_active_now", o.open.active, null, null],
          ...overdue.map((r): (string | number | null)[] => [`overdue_tasks_now: ${r.label}`, r.count, null, null]),
        ],
      };
    }
    case "breakdown": {
      const b = await reports.breakdown(actor, { filters: f, groupBy: params.groupBy });
      return {
        header: [
          b.groupLabel,
          "created",
          "open_now",
          "resolved",
          "ai_resolved",
          "first_response_median_hours",
          "resolution_median_hours",
          "sla_first_response_rate",
          "sla_resolution_rate",
          "sla_breaches",
          "merged",
          "split",
        ],
        rows: b.rows.map((r) => [
          r.label,
          r.created,
          r.open,
          r.resolved,
          r.aiResolved,
          hours(r.firstResponseMedian),
          hours(r.resolutionMedian),
          r.slaFirstResponse.rate,
          r.slaResolution.rate,
          r.slaBreaches,
          r.merged,
          r.split,
        ]),
      };
    }
  }
}

export async function GET(request: NextRequest) {
  await connection();
  const actor = await getCurrentActor();
  if (!actor) return Response.json({ error: "Sign in to export reports" }, { status: 401 });

  const search = request.nextUrl.searchParams;
  const name = search.get("report") as ReportName;
  if (!REPORTS.includes(name)) {
    return Response.json({ error: `Pick a report: ${REPORTS.join(", ")}` }, { status: 400 });
  }
  const raw: Record<string, string | string[]> = {};
  for (const key of new Set(search.keys())) {
    const values = search.getAll(key);
    raw[key] = values.length === 1 ? values[0] : values;
  }
  try {
    // Days start at midnight in the organisation's time zone, like the page.
    const params = parseReportParams(raw, undefined, await reports.reportTimeZone(actor));
    const table = await build(name, actor, params);
    const filename = `unseat-${name}-${params.fromDate}-to-${params.toDate}.csv`;
    return new Response(toCsv(table.header, table.rows), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    const { status, body } = toHttpError(err);
    return Response.json(body, { status });
  }
}
