// /tickets/views: Manage views. Everyone arranges their own sidebar here;
// admins can also change shared views and set the team's default order.

import { ChevronLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { ManageViews, type ManagedView } from "@/components/views/manage-views";
import { formatViewCount, viewCounts } from "@/components/views/view-counts";
import { requireStaff } from "@/lib/auth/session";
import * as views from "@/lib/services/views";

export const metadata: Metadata = { title: "Manage views" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

export default async function ManageViewsPage() {
  await connection();
  const { actor, user } = await requireStaff();
  const [list, counts] = await Promise.all([views.listViews(actor), viewCounts(actor)]);
  const managed: ManagedView[] = list.map((v) => ({
    id: v.id,
    name: v.name,
    shared: v.visibility === "shared",
    builtIn: v.createdBy === null && v.visibility === "shared",
    createdByName: v.createdBy?.name ?? null,
    hidden: v.hidden,
    isDefault: v.isDefault,
    archivedFields: v.archivedFields.map((f) => f.label),
    canEdit: v.canEdit,
    canShare: v.canShare,
    count: counts.has(v.id) ? formatViewCount(counts.get(v.id)!) : null,
  }));
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6 sm:py-8">
      <Link href="/tickets" className="press -ml-1 inline-flex h-11 items-center gap-1 rounded-md px-1 text-[0.82rem] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground">
        <ChevronLeft aria-hidden className="size-4" />
        Tickets
      </Link>
      <h1 className="mt-2 text-2xl">Manage views</h1>
      <p className="mt-1 text-[0.85rem] text-muted-foreground">
        Drag to reorder your sidebar, star the view Tickets opens first, and hide the ones you don&apos;t use. To make a new view, filter the inbox and choose Save view.
      </p>
      {managed.length === 0 ? (
        <p className="mt-5 rounded-xl border border-dashed px-4 py-8 text-center text-[0.85rem] text-muted-foreground">No views yet. Filter the inbox, then choose Save view.</p>
      ) : (
        <ManageViews views={managed} isAdmin={user.role === "admin"} />
      )}
    </div>
  );
}
