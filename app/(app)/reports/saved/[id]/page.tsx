// /reports/saved/<id>: a saved report, open in the builder. The settings
// start as saved; change them and the preview follows (in the URL, like
// /reports/new). Save changes if it's yours, or save your own copy.

import { Users } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { BuilderForm } from "@/components/reports/builder/builder-form";
import { ReportPreview, loadBuilderOptions, runForPreview } from "@/components/reports/builder/preview";
import { SavedReportControls } from "@/components/reports/builder/save-controls";
import { CHART_COLORS } from "@/components/reports/chart-colors";
import { ReportsNav } from "@/components/reports/reports-nav";
import { requireStaff } from "@/lib/auth/session";
import { NotFound, ValidationFailed } from "@/lib/errors";
import { parseBuilderParams } from "@/lib/reports/builder-params";
import * as saved from "@/lib/services/reports-saved";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Saved report" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

export default async function SavedReportPage({ params, searchParams }: PageProps<"/reports/saved/[id]">) {
  await connection();
  const { actor, user } = await requireStaff();
  const { id } = await params;
  let report: saved.SavedReportDto;
  try {
    report = await saved.getReport(actor, { id });
  } catch (err) {
    if (err instanceof NotFound || err instanceof ValidationFailed) notFound();
    throw err;
  }
  const query = await searchParams;
  const def = query.metric ? parseBuilderParams(query) : report.definition;
  const [options, run, pinTargets] = await Promise.all([loadBuilderOptions(actor), runForPreview(actor, def), saved.listPinTargets(actor)]);

  return (
    <div className={cn("mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8", CHART_COLORS)}>
      <ReportsNav isAdmin={user.role === "admin"} />
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="min-w-0 text-2xl break-words">{report.name}</h1>
        {report.visibility === "shared" ? (
          <span className="inline-flex items-center gap-1 rounded-md bg-secondary px-1.5 py-0.5 text-[0.75rem] text-muted-foreground">
            <Users aria-hidden className="size-3.5" />
            Shared with everyone
          </span>
        ) : (
          <span className="rounded-md bg-secondary px-1.5 py-0.5 text-[0.75rem] text-muted-foreground">Only you</span>
        )}
      </div>
      <p className="mt-1 text-[0.85rem] text-muted-foreground">
        {report.description ? `${report.description} · ` : ""}
        {report.visibility === "shared" ? `By ${report.createdBy.name}` : "Private to you"}
      </p>
      <div className="mt-5">
        <BuilderForm
          initial={def}
          options={options}
          issues={run.issues}
          actions={<SavedReportControls report={report} isAdmin={user.role === "admin"} pinTargets={pinTargets} />}
        >
          <ReportPreview run={run} title={report.name} />
        </BuilderForm>
      </div>
    </div>
  );
}
