// The builder's preview card, and the data it needs. Shared by "new report"
// and "edit report", which differ only in what Save does.

import { CircleAlert } from "lucide-react";
import { ReportView, describeReport } from "@/components/reports/report-view";
import type { Actor } from "@/lib/auth/actor";
import { ValidationFailed } from "@/lib/errors";
import { formatDayRange } from "@/lib/reports/format";
import type { ReportDefinitionInput } from "@/lib/reports/definition";
import { chainOptions } from "@/lib/reports/sql";
import * as reports from "@/lib/services/reports";
import type { BuilderOptions } from "./builder-form";

const BUILT_IN_GROUP_OPTIONS = [
  { value: "status", label: "Status" },
  { value: "priority", label: "Priority" },
  { value: "category", label: "Category" },
  { value: "assignee", label: "Assignee" },
  { value: "team", label: "Department" },
  { value: "channel", label: "Channel" },
  { value: "tag", label: "Tag" },
];

/** Everything the settings panel offers: fields to split and filter by, people and categories. */
export async function loadBuilderOptions(actor: Actor): Promise<BuilderOptions> {
  const [fields, assignees, categories, teams] = await Promise.all([
    reports.listReportFields(actor),
    reports.listReportAssignees(actor),
    reports.listReportCategories(actor),
    reports.listReportTeams(actor),
  ]);
  const active = fields.filter((f) => !f.archived);
  return {
    // Dependent fields' options carry their chain ("Toyota › Corolla") in the filter lists.
    fields: active.map((f) => ({ ...f, options: chainOptions(f, fields) })),
    assignees,
    categories,
    teams,
    groupOptions: [...BUILT_IN_GROUP_OPTIONS, ...active.filter((f) => f.type !== "paragraph").map((f) => ({ value: `custom.${f.key}`, label: f.label }))],
  };
}

export type PreviewRun = { result: reports.RunReportResult | null; issues: Record<string, string> };

/** Runs the report, turning "this combination can't run" into messages per setting. */
export async function runForPreview(actor: Actor, def: ReportDefinitionInput): Promise<PreviewRun> {
  try {
    return { result: await reports.runReport(actor, def), issues: {} };
  } catch (err) {
    if (!(err instanceof ValidationFailed)) throw err;
    const issues: Record<string, string> = {};
    for (const [path, message] of Object.entries(err.issues)) {
      const top = path.split(".")[0];
      // Filter problems (an unknown field, a bad value) all show under the filters.
      const key = top === "custom" || top === "filters" ? "filters" : top;
      issues[key] ??= message;
    }
    return { result: null, issues };
  }
}

export function ReportPreview({ run, title }: { run: PreviewRun; title?: string }) {
  const r = run.result;
  return (
    <section aria-label="Preview" className="rounded-xl border bg-card p-4 sm:p-5">
      {r ? (
        <>
          <h2 className="text-[0.95rem] font-medium">{title ?? describeReport(r)}</h2>
          <p className="mt-0.5 text-[0.78rem] text-muted-foreground">
            {r.metric.snapshot ? "Right now" : formatDayRange(r.range.fromDay, r.range.toDay)} · {r.range.timeZone.replace(/_/g, " ")}
          </p>
          <div className="mt-4">
            <ReportView result={r} />
          </div>
          {r.unpricedModels.length > 0 && (
            <p className="mt-3 text-[0.75rem] text-muted-foreground">No price set for {r.unpricedModels.join(", ")}, so it isn&apos;t in the total.</p>
          )}
        </>
      ) : (
        <div role="alert" className="flex items-start gap-2 py-6 text-[0.85rem]">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
          <p>This report can&apos;t run yet: {Object.values(run.issues).join(" ")}</p>
        </div>
      )}
    </section>
  );
}
