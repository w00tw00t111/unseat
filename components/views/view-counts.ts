// Live ticket counts for saved views, shared by the sidebar, the phone
// views menu and the Manage views page. One query per request (cache), and
// only for the first 25 views that aren't hidden (views.countViews).

import { cache } from "react";
import type { Actor } from "@/lib/auth/actor";
import * as views from "@/lib/services/views";

// Keyed by who's asking, not by the actor object: the sidebar and the page
// each resolve their own actor, and should still share one query.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the argument is only the cache key
const slot = cache((who: string): { counts: Promise<Map<string, number>> | null } => ({ counts: null }));

export function viewCounts(actor: Actor): Promise<Map<string, number>> {
  const s = slot(`${actor.type}:${actor.id}`);
  s.counts ??= views.countViews(actor).then((counts) => new Map(counts.map((c) => [c.viewId, c.count])));
  return s.counts;
}

export { defaultViewId, formatViewCount } from "./view-format";
