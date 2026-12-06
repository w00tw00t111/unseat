// Class names shared by the split and clone dialogs, matching the other
// dialogs in the app (runbook actions, departments): one button pair, one
// dialog surface, so these read as part of the same system.

import { cn } from "@/lib/utils";

const HOVER_FINE = "[@media(hover:hover)_and_(pointer:fine)]";

const BUTTON =
  "press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg px-3.5 text-[0.85rem] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 sm:h-9";
export const SECONDARY = cn(BUTTON, `border bg-card ${HOVER_FINE}:hover:bg-secondary`);
export const PRIMARY = cn(BUTTON, `bg-primary text-primary-foreground ${HOVER_FINE}:hover:bg-primary/85`);

export const BACKDROP =
  "fixed inset-0 isolate z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0";

/** Wider than a confirm dialog: these hold a short form. Scrolls inside on a small screen. */
export const POPUP =
  "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-xl bg-popover p-5 text-sm text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none sm:max-w-lg data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95";

/** A labelled checkbox row: the whole row is the target (44px on touch). */
export const CHECK_ROW = "flex min-h-11 cursor-pointer items-center gap-2.5 rounded-md px-1 text-[0.85rem] sm:min-h-8";
export const CHECKBOX = "size-4 shrink-0 accent-[var(--primary)]";

export const SECTION_LABEL = "text-[0.72rem] font-medium tracking-wide text-muted-foreground uppercase";
