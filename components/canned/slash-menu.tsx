"use client";

// The quick list under the cursor when the agent types "/" in the reply box:
// "/vpn" narrows it to matching canned responses, ↑/↓ move, Enter or Tab
// inserts, Esc closes. It never takes focus from the text; the editor hands
// it those keys while it's open (RichReply's onSlashKey).

import { searchResponses, scopeLabel, type CannedResponseDto } from "@/lib/canned/view";
import type { SlashState } from "@/components/editor/rich-reply";
import { cn } from "@/lib/utils";

/** How many matches the quick list shows; the picker has the rest. */
export const SLASH_LIMIT = 6;

/** The matches for what's typed after the slash. */
export function slashMatches(list: readonly CannedResponseDto[], query: string): CannedResponseDto[] {
  return searchResponses(list, query).slice(0, SLASH_LIMIT);
}

export function SlashMenu({
  slash,
  matches,
  loading,
  activeIndex,
  onPick,
  onHover,
}: {
  slash: SlashState;
  matches: CannedResponseDto[];
  loading: boolean;
  activeIndex: number;
  onPick: (response: CannedResponseDto) => void;
  onHover: (index: number) => void;
}) {
  // Below the slash, kept on screen; above it when there's no room below.
  const width = 320;
  const left = Math.max(8, Math.min(slash.left, (typeof window === "undefined" ? 1024 : window.innerWidth) - width - 8));
  const below = typeof window === "undefined" || slash.bottom + 260 < window.innerHeight;
  const position = below ? { top: slash.bottom + 6 } : { bottom: (typeof window === "undefined" ? 0 : window.innerHeight) - slash.top + 6 };

  return (
    <div
      role="listbox"
      aria-label="Canned responses"
      data-testid="canned-slash-menu"
      style={{ position: "fixed", left, width, ...position }}
      className="z-50 overflow-hidden rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg ring-1 ring-foreground/5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95 motion-safe:duration-100"
      // Clicking a row must not move focus out of the editor.
      onMouseDown={(e) => e.preventDefault()}
    >
      {matches.length === 0 ? (
        <p className="px-2.5 py-2 text-[0.78rem] text-muted-foreground">
          {loading ? "Loading canned responses…" : slash.query ? `No canned response matches "/${slash.query}".` : "No canned responses yet."}
        </p>
      ) : (
        matches.map((r, i) => (
          <div
            key={r.id}
            role="option"
            aria-selected={i === activeIndex}
            onMouseEnter={() => onHover(i)}
            onClick={() => onPick(r)}
            className={cn("cursor-pointer rounded-md px-2.5 py-1.5", i === activeIndex && "bg-link/10")}
          >
            <div className="flex items-center gap-2">
              <span className="truncate text-[0.82rem] font-medium">{r.title}</span>
              {r.shortcut && <span className="ml-auto shrink-0 font-mono text-[0.7rem] text-muted-foreground">/{r.shortcut}</span>}
            </div>
            <p className="truncate text-[0.72rem] text-muted-foreground">
              {scopeLabel(r)} · {r.bodyText}
            </p>
          </div>
        ))
      )}
      <p className="mt-1 border-t px-2.5 pt-1.5 pb-1 text-[0.7rem] text-muted-foreground">
        <kbd className="font-mono">↵</kbd> insert · <kbd className="font-mono">Esc</kbd> close · Ctrl+/ browse all
      </p>
    </div>
  );
}
