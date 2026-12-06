// Shared class names for the Settings, Reporting screen, so its buttons and
// cards match the other settings pages (departments, fields).

import { cn } from "@/lib/utils";

export const CARD = "rounded-xl border bg-card";

const FOCUS = "outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50";

export const PRIMARY_BUTTON = cn(
  "press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-foreground sm:h-9",
  "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85",
  FOCUS,
);

export const SECONDARY_BUTTON = cn(
  "press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border bg-card px-3 text-[0.82rem] font-medium sm:h-8",
  "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary",
  FOCUS,
);

export const DANGER_BUTTON = cn(
  "press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-destructive/30 bg-card px-3 text-[0.82rem] font-medium text-destructive sm:h-8",
  "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-destructive/10",
  FOCUS,
);
