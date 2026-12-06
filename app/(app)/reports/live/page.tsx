// /reports/live: everyone's numbers right now, refreshed every minute. The
// same numbers a TV wallboard shows, for anyone signed in.

import type { Metadata } from "next";
import { connection } from "next/server";
import { CHART_COLORS } from "@/components/reports/chart-colors";
import { ReportsNav } from "@/components/reports/reports-nav";
import { LiveScreen } from "@/components/reports/wall/live-screen";
import { requireStaff } from "@/lib/auth/session";
import * as wallboards from "@/lib/services/wallboards";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Live" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

export default async function LivePage() {
  await connection();
  const { actor, user } = await requireStaff();
  const initial = await wallboards.liveBoard(actor);
  return (
    <div className={cn("mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8", CHART_COLORS)}>
      <ReportsNav isAdmin={user.role === "admin"} />
      <h1 className="mt-4 text-2xl">Live</h1>
      <p className="mt-1 mb-5 text-[0.85rem] text-muted-foreground">Right now, across every ticket. Refreshes every minute. &quot;Today&quot; starts at midnight in {initial.timeZone.replace(/_/g, " ")}.</p>
      <LiveScreen initial={initial} />
    </div>
  );
}
