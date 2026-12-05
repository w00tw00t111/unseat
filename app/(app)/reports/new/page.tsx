// /reports/new: the report builder. The settings live in the URL
// (lib/reports/builder-params.ts), so this page renders the preview on the
// server from the address, and every change is just a new address.

import type { Metadata } from "next";
import { connection } from "next/server";
import { BuilderForm } from "@/components/reports/builder/builder-form";
import { CHART_COLORS } from "@/components/reports/chart-colors";
import { ReportPreview, loadBuilderOptions, runForPreview } from "@/components/reports/builder/preview";
import { SaveNewReport } from "@/components/reports/builder/save-controls";
import { ReportsNav } from "@/components/reports/reports-nav";
import { requireStaff } from "@/lib/auth/session";
import { parseBuilderParams } from "@/lib/reports/builder-params";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "New report" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

export default async function NewReportPage({ searchParams }: PageProps<"/reports/new">) {
  await connection();
  const { actor, user } = await requireStaff();
  const def = parseBuilderParams(await searchParams);
  const [options, run] = await Promise.all([loadBuilderOptions(actor), runForPreview(actor, def)]);

  return (
    <div className={cn("mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8", CHART_COLORS)}>
      <ReportsNav isAdmin={user.role === "admin"} />
      <h1 className="mt-4 text-2xl">New report</h1>
      <p className="mt-1 text-[0.85rem] text-muted-foreground">Pick a metric and how to split it. The preview updates as you go.</p>
      <div className="mt-5">
        <BuilderForm initial={def} options={options} issues={run.issues} actions={<SaveNewReport isAdmin={user.role === "admin"} />}>
          <ReportPreview run={run} />
        </BuilderForm>
      </div>
    </div>
  );
}
