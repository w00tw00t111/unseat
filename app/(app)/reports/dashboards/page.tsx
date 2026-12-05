// /reports/dashboards: your private dashboards and the team's shared ones.

import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { NewDashboardButton } from "@/components/reports/dashboard/dashboard-controls";
import { ItemList, itemMeta, type ItemRow } from "@/components/reports/item-list";
import { ReportsNav } from "@/components/reports/reports-nav";
import { requireStaff } from "@/lib/auth/session";
import { RANGE_PRESETS } from "@/lib/reports/definition";
import * as saved from "@/lib/services/reports-saved";

export const metadata: Metadata = { title: "Dashboards" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function summary(d: saved.DashboardDto): string {
  const tiles = d.tileCount === 0 ? "No reports yet" : d.tileCount === 1 ? "1 report" : `${d.tileCount} reports`;
  const range = d.range ? RANGE_PRESETS.find((p) => p.value === d.range)?.label.toLowerCase() : null;
  return [d.description, tiles, range].filter(Boolean).join(" · ");
}

export default async function DashboardsPage({ searchParams }: PageProps<"/reports/dashboards">) {
  await connection();
  const { actor, user } = await requireStaff();
  const params = await searchParams;
  const [mine, shared] = await Promise.all([
    saved.listDashboards(actor, { scope: "mine", cursor: one(params.mine) }),
    saved.listDashboards(actor, { scope: "shared", cursor: one(params.shared) }),
  ]);
  const rows = (items: saved.DashboardDto[]): ItemRow[] =>
    items.map((d) => ({
      id: d.id,
      href: `/reports/dashboards/${d.id}`,
      name: d.name,
      summary: summary(d),
      meta: itemMeta(d.createdBy.name, d.updatedAt),
      shared: d.visibility === "shared",
    }));
  const moreLink = (key: "mine" | "shared", cursor: string | null) => {
    if (!cursor) return null;
    const q = new URLSearchParams();
    for (const k of ["mine", "shared"] as const) if (k !== key && one(params[k])) q.set(k, one(params[k])!);
    q.set(key, cursor);
    return `/reports/dashboards?${q}`;
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
      <ReportsNav isAdmin={user.role === "admin"} />
      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl">Dashboards</h1>
          <p className="mt-1 text-[0.85rem] text-muted-foreground">Saved reports side by side, with one date range for all of them.</p>
        </div>
        <NewDashboardButton isAdmin={user.role === "admin"} />
      </div>

      <h2 className="mt-8 mb-2 text-[0.95rem] font-medium">Yours</h2>
      <ItemList
        label="Your dashboards"
        items={rows(mine.items)}
        more={moreLink("mine", mine.nextCursor)}
        empty={
          <>
            No dashboards yet. Open a{" "}
            <Link href="/reports/saved" className="text-foreground underline underline-offset-3">
              saved report
            </Link>{" "}
            and pin it to a new one.
          </>
        }
      />

      <h2 className="mt-8 mb-2 text-[0.95rem] font-medium">Shared with the team</h2>
      <ItemList
        label="Shared dashboards"
        items={rows(shared.items)}
        more={moreLink("shared", shared.nextCursor)}
        empty={user.role === "admin" ? "Share one of your dashboards and the whole team sees it here." : "When an admin shares a dashboard, it shows up here."}
      />
    </div>
  );
}
