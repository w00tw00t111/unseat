// /reports/dashboards/<id>: saved reports side by side. Each tile loads on
// its own (a slow report doesn't hold up the rest). The dashboard's date
// range, when set, applies to every tile.

import { Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { CHART_COLORS } from "@/components/reports/chart-colors";
import { DashboardMenu, DashboardRange } from "@/components/reports/dashboard/dashboard-controls";
import { DashboardTile } from "@/components/reports/dashboard/tile";
import { ReportsNav } from "@/components/reports/reports-nav";
import { requireStaff } from "@/lib/auth/session";
import { NotFound, ValidationFailed } from "@/lib/errors";
import { RANGE_PRESETS, type RangePresetValue } from "@/lib/reports/definition";
import * as saved from "@/lib/services/reports-saved";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Dashboard" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

export default async function DashboardPage({ params, searchParams }: PageProps<"/reports/dashboards/[id]">) {
  await connection();
  const { actor, user } = await requireStaff();
  const { id } = await params;
  let dashboard: Awaited<ReturnType<typeof saved.getDashboard>>;
  try {
    dashboard = await saved.getDashboard(actor, { id });
  } catch (err) {
    if (err instanceof NotFound || err instanceof ValidationFailed) notFound();
    throw err;
  }
  // Someone who can't edit the dashboard may still look at another range.
  const asked = (await searchParams).range;
  const viewing = RANGE_PRESETS.some((p) => p.value === asked) ? (asked as RangePresetValue) : null;
  const range = viewing ?? dashboard.range;

  return (
    <div className={cn("mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 sm:py-8", CHART_COLORS)}>
      <ReportsNav isAdmin={user.role === "admin"} />
      <div className="mt-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="min-w-0 text-2xl break-words">{dashboard.name}</h1>
            {dashboard.visibility === "shared" ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-secondary px-1.5 py-0.5 text-[0.75rem] text-muted-foreground">
                <Users aria-hidden className="size-3.5" />
                Shared with the team
              </span>
            ) : (
              <span className="rounded-md bg-secondary px-1.5 py-0.5 text-[0.75rem] text-muted-foreground">Only you</span>
            )}
          </div>
          <p className="mt-1 text-[0.85rem] text-muted-foreground">
            {dashboard.description ? `${dashboard.description} · ` : ""}
            {dashboard.visibility === "shared" ? `By ${dashboard.createdBy.name}` : "Private to you"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DashboardRange dashboard={dashboard} viewing={viewing} />
          <DashboardMenu dashboard={dashboard} />
        </div>
      </div>

      {dashboard.tiles.length === 0 ? (
        <div className="mt-6 rounded-xl border border-dashed px-4 py-10 text-center text-[0.85rem] text-muted-foreground">
          Nothing pinned yet. Open a{" "}
          <Link href="/reports/saved" className="text-foreground underline underline-offset-3">
            saved report
          </Link>{" "}
          and use Pin to add it here.
        </div>
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-6">
          {dashboard.tiles.map((tile, i) => (
            <DashboardTile key={tile.id} actor={actor} tile={tile} range={range} canEdit={dashboard.canEdit} first={i === 0} last={i === dashboard.tiles.length - 1} />
          ))}
        </div>
      )}
    </div>
  );
}
