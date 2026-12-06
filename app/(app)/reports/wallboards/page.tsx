// /reports/wallboards: admins make and manage TV wallboards.

import type { Metadata } from "next";
import { connection } from "next/server";
import { ReportsNav } from "@/components/reports/reports-nav";
import { WallboardsManager } from "@/components/reports/wall/wallboards-manager";
import { requireAdmin } from "@/lib/auth/session";
import { chainOptions } from "@/lib/reports/sql";
import * as reports from "@/lib/services/reports";
import * as wallboards from "@/lib/services/wallboards";
import { BUILTIN_FIELDS } from "@/lib/workflows/conditions";

export const metadata: Metadata = { title: "Wallboards" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

export default async function WallboardsPage() {
  await connection();
  const { actor } = await requireAdmin();
  const [boards, fields, assignees, categories, teams] = await Promise.all([
    wallboards.listWallboards(actor),
    reports.listReportFields(actor),
    reports.listReportAssignees(actor),
    reports.listReportCategories(actor),
    reports.listReportTeams(actor),
  ]);
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
      <ReportsNav isAdmin />
      <WallboardsManager boards={boards} options={{
          fields: fields.filter((f) => !f.archived).map((f) => ({ ...f, options: chainOptions(f, fields) })),
          assignees,
          categories,
          teams,
          origins: BUILTIN_FIELDS.find((f) => f.field === "created_via")?.options ?? [],
        }} />
    </div>
  );
}
