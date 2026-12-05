// /reports/saved: your private reports and the ones shared with the team.

import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { ItemList, itemMeta, type ItemRow } from "@/components/reports/item-list";
import { ReportsNav } from "@/components/reports/reports-nav";
import { buttonVariants } from "@/components/ui/button";
import { requireStaff } from "@/lib/auth/session";
import { summarizeDefinition } from "@/lib/reports/summary";
import * as reports from "@/lib/services/reports";
import * as saved from "@/lib/services/reports-saved";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Saved reports" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function SavedReportsPage({ searchParams }: PageProps<"/reports/saved">) {
  await connection();
  const { actor, user } = await requireStaff();
  const params = await searchParams;
  const [mine, shared, fields] = await Promise.all([
    saved.listReports(actor, { scope: "mine", cursor: one(params.mine) }),
    saved.listReports(actor, { scope: "shared", cursor: one(params.shared) }),
    reports.listReportFields(actor),
  ]);
  const labels = Object.fromEntries(fields.map((f) => [f.key, f.label]));
  const rows = (items: saved.SavedReportDto[]): ItemRow[] =>
    items.map((r) => ({
      id: r.id,
      href: `/reports/saved/${r.id}`,
      name: r.name,
      summary: r.description ? `${r.description} · ${summarizeDefinition(r.definition, labels)}` : summarizeDefinition(r.definition, labels),
      meta: itemMeta(r.createdBy.name, r.updatedAt),
      shared: r.visibility === "shared",
    }));
  const moreLink = (key: "mine" | "shared", cursor: string | null) => {
    if (!cursor) return null;
    const q = new URLSearchParams();
    for (const k of ["mine", "shared"] as const) if (k !== key && one(params[k])) q.set(k, one(params[k])!);
    q.set(key, cursor);
    return `/reports/saved?${q}`;
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
      <ReportsNav isAdmin={user.role === "admin"} />
      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl">Saved reports</h1>
          <p className="mt-1 text-[0.85rem] text-muted-foreground">Build a report once, then open it any time or pin it to a dashboard.</p>
        </div>
        <Link href="/reports/new" className={cn(buttonVariants(), "press h-11 sm:h-9")}>
          <Plus aria-hidden />
          New report
        </Link>
      </div>

      <h2 className="mt-8 mb-2 text-[0.95rem] font-medium">Yours</h2>
      <ItemList
        label="Your reports"
        items={rows(mine.items)}
        more={moreLink("mine", mine.nextCursor)}
        empty={
          <>
            Nothing saved yet.{" "}
            <Link href="/reports/new" className="text-foreground underline underline-offset-3">
              Build a report
            </Link>{" "}
            and it shows up here. Only you can see it.
          </>
        }
      />

      <h2 className="mt-8 mb-2 text-[0.95rem] font-medium">Shared with the team</h2>
      <ItemList
        label="Shared reports"
        items={rows(shared.items)}
        more={moreLink("shared", shared.nextCursor)}
        empty={user.role === "admin" ? "Share one of your reports and the whole team sees it here." : "When an admin shares a report, it shows up here."}
      />
    </div>
  );
}
