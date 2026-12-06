// Saved views under Tickets in the sidebar: the person's views in their
// order (hidden ones left out), each with a live count. The list shows at
// once; the counts fill in when their one query returns.

import { Settings2 } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import type { Actor } from "@/lib/auth/actor";
import { getCurrentActor } from "@/lib/auth/session";
import * as views from "@/lib/services/views";
import { defaultViewId, formatViewCount, viewCounts } from "./view-counts";
import { ViewLink } from "./view-link";

async function ViewCount({ actor, id }: { actor: Actor; id: string }) {
  const count = (await viewCounts(actor)).get(id);
  // Views past the first 25 get no count rather than a wrong one.
  if (count === undefined) return null;
  return <span className="shrink-0 text-[0.75rem] text-muted-foreground tabular-nums">{formatViewCount(count)}</span>;
}

export async function SidebarViews() {
  const actor = await getCurrentActor();
  if (!actor) return null;
  const all = await views.listViews(actor);
  const shown = all.filter((v) => !v.hidden);
  const defaultId = defaultViewId(all);
  return (
    <div className="mt-0.5 mb-1">
      {shown.length > 0 && (
        <ul aria-label="Saved views" className="flex flex-col gap-px">
          {shown.map((v) => (
            <li key={v.id}>
              <ViewLink id={v.id} name={v.name} shared={v.visibility === "shared"} isDefault={v.id === defaultId}>
                <Suspense fallback={null}>
                  <ViewCount actor={actor} id={v.id} />
                </Suspense>
              </ViewLink>
            </li>
          ))}
        </ul>
      )}
      <Link
        href="/tickets/views"
        className="press mt-px flex h-8 items-center gap-2 rounded-md pr-2 pl-[2.1rem] text-[0.75rem] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-7 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
      >
        <Settings2 aria-hidden className="size-3.5" />
        Manage views
      </Link>
    </div>
  );
}
