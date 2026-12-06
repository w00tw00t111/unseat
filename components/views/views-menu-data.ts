// What ViewsMenu needs, loaded on the server by the page that mounts it.

import type { Actor } from "@/lib/auth/actor";
import * as views from "@/lib/services/views";
import { defaultViewId, formatViewCount, viewCounts } from "./view-counts";
import type { ViewsMenuItem } from "./views-menu";

/**
 * The person's visible views with counts, and which one is on screen: the
 * `view` in the URL if it's one of theirs, else their default.
 */
export async function loadViewsMenu(actor: Actor, viewParam: string | null): Promise<{ views: ViewsMenuItem[]; activeId: string | null }> {
  const [all, counts] = await Promise.all([views.listViews(actor), viewCounts(actor)]);
  const shown = all.filter((v) => !v.hidden);
  const activeId = viewParam && all.some((v) => v.id === viewParam) ? viewParam : viewParam ? null : defaultViewId(all);
  return {
    views: shown.map((v) => ({ id: v.id, name: v.name, shared: v.visibility === "shared", count: counts.has(v.id) ? formatViewCount(counts.get(v.id)!) : null })),
    activeId,
  };
}
