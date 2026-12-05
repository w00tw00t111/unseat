// The numbers a TV wallboard can show, with their labels. Plain data, so
// both the server (lib/services/wallboards.ts) and the admin page use it.

export const WALLBOARD_TILES = [
  "open_now",
  "unassigned",
  "new_today",
  "resolved_today",
  "ai_resolved_today",
  "first_response_today",
  "sla_breached",
  "sla_soon",
  "oldest_open",
  "open_by_priority",
] as const;
export type WallboardTileKind = (typeof WALLBOARD_TILES)[number];

export const WALLBOARD_TILE_INFO: Record<WallboardTileKind, { label: string; help: string }> = {
  open_now: { label: "Open tickets", help: "New, open or waiting right now." },
  unassigned: { label: "Unassigned", help: "Open tickets nobody has picked up." },
  new_today: { label: "New today", help: "Tickets that arrived since midnight." },
  resolved_today: { label: "Resolved today", help: "Tickets resolved since midnight." },
  ai_resolved_today: { label: "Resolved by AI today", help: "Resolved by the AI since midnight, with no person replying." },
  first_response_today: { label: "First reply today", help: "Median time to the first reply, for replies sent since midnight." },
  sla_breached: { label: "SLA breached", help: "Tickets past a first-reply or resolution target that's still running." },
  sla_soon: { label: "SLA due soon", help: "Tickets past 75% of a target's time, not yet due." },
  oldest_open: { label: "Oldest open ticket", help: "How long the oldest open ticket has waited." },
  open_by_priority: { label: "Open by priority", help: "Open tickets at each priority." },
};

/** What a new board shows unless the admin picks otherwise. */
export const DEFAULT_TILES: WallboardTileKind[] = ["open_now", "unassigned", "new_today", "resolved_today", "sla_breached", "sla_soon", "first_response_today", "open_by_priority"];
