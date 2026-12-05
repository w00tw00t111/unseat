"use client";

// The live numbers, refreshed on a timer: on a TV through its secret link
// (/wall/uw_...) or for signed-in staff at /reports/live.
//
// It never goes blank. If a refresh fails (the Wi-Fi drops, the server
// restarts), the last numbers stay up with "Stale since 14:05" and it keeps
// retrying. Only a link that has been turned off clears the numbers, since
// that's an admin saying the screen should stop.

import { CircleAlert, WifiOff } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { formatCount, formatValue } from "@/lib/reports/format";
import type { WallboardData, WallboardTile } from "@/lib/services/wallboards";
import { cn } from "@/lib/utils";

export type LoadResult = { ok: true; data: WallboardData } | { ok: false; gone: boolean };

/** After a failed refresh, try again sooner than the usual interval (but not hammer the server). */
const RETRY_SECONDS = 15;

const clock = (iso: string, timeZone: string) =>
  new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone });

export function WallboardScreen({ initial, load, variant }: { initial: WallboardData; load: () => Promise<LoadResult>; variant: "tv" | "page" }) {
  const [data, setData] = useState(initial);
  const [staleSince, setStaleSince] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  // The latest load, so the timer always calls the current one.
  const loadRef = useRef(load);
  // Marks the screen as refreshing itself once the timer is running (tests wait on it).
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    if (gone) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (seconds: number) => {
      clearTimeout(timer);
      timer = setTimeout(tick, seconds * 1000);
    };
    async function tick() {
      let result: LoadResult;
      try {
        result = await loadRef.current();
      } catch {
        result = { ok: false, gone: false };
      }
      if (cancelled) return;
      if (result.ok) {
        setData(result.data);
        setStaleSince(null);
        schedule(result.data.refreshSeconds);
      } else if (result.gone) {
        setGone(true);
      } else {
        // Keep the numbers; say how old they are.
        setStaleSince((s) => s ?? data.generatedAt);
        schedule(Math.min(RETRY_SECONDS, data.refreshSeconds));
      }
    }
    schedule(data.refreshSeconds);
    // A screen that wakes up (laptop lid, browser tab) refreshes straight away.
    const onVisible = () => document.visibilityState === "visible" && schedule(0);
    document.addEventListener("visibilitychange", onVisible);
    if (rootRef.current) rootRef.current.dataset.live = "on";
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [gone, data.generatedAt, data.refreshSeconds]);

  if (gone) {
    return (
      <div role="alert" className={cn("grid place-items-center text-center", variant === "tv" ? "min-h-dvh p-8" : "py-16")}>
        <div className="max-w-md">
          <CircleAlert aria-hidden className="mx-auto size-8 text-muted-foreground" />
          <p className="mt-4 text-xl">This wallboard link has been turned off.</p>
          <p className="mt-2 text-muted-foreground">Ask an admin for a new link (Reports › Wallboards).</p>
        </div>
      </div>
    );
  }

  const tv = variant === "tv";
  // Full rows on a TV: 8 numbers sit as 4 + 4, 6 as 3 + 3, never 5 + 3 with a hole.
  const n = data.tiles.length;
  const columns = n <= 4 ? n : n <= 6 ? 3 : n <= 8 ? 4 : 5;
  return (
    <div ref={rootRef} className={cn(tv && "flex min-h-dvh flex-col p-[clamp(1rem,2.5vw,3rem)]")}>
      <header className={cn("flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1", tv ? "mb-[clamp(1rem,2vw,2.5rem)]" : "mb-4")}>
        {tv && <h1 className="text-[clamp(1.5rem,2.6vw,3rem)] leading-tight font-semibold tracking-tight">{data.name}</h1>}
        <p className={cn("flex items-center gap-2 text-muted-foreground tabular-nums", tv ? "text-[clamp(1rem,1.3vw,1.6rem)]" : "text-[0.82rem]")} aria-live="polite">
          {staleSince ? (
            <span className="inline-flex items-center gap-2 rounded-md bg-warning-soft px-2 py-0.5 text-warning" data-testid="stale">
              <WifiOff aria-hidden className="size-[1em]" />
              Stale since {clock(staleSince, data.timeZone)}
            </span>
          ) : (
            <span>Updated {clock(data.generatedAt, data.timeZone)}</span>
          )}
        </p>
      </header>

      <ul
        aria-label="Live numbers"
        style={{ "--cols": columns } as CSSProperties}
        className={cn(
          "grid flex-1 gap-[clamp(0.75rem,1.2vw,1.5rem)]",
          tv
            ? "grid-cols-2 md:grid-cols-3 lg:auto-rows-fr lg:grid-cols-[repeat(var(--cols),minmax(0,1fr))]"
            : "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5",
        )}
      >
        {data.tiles.map((tile) => (
          <Tile key={tile.kind} tile={tile} tv={tv} />
        ))}
      </ul>
    </div>
  );
}

function Tile({ tile, tv }: { tile: WallboardTile; tv: boolean }) {
  const alarm = (tile.kind === "sla_breached" || tile.kind === "sla_soon") && (tile.value ?? 0) > 0;
  return (
    <li
      aria-label={`${tile.label}: ${tile.groups ? tile.groups.map((g) => `${g.label} ${g.value}`).join(", ") : formatValue(tile.unit, tile.value)}`}
      data-kind={tile.kind}
      className={cn(
        "flex min-w-0 flex-col rounded-xl border bg-card",
        tv ? "p-[clamp(1rem,1.6vw,2rem)]" : "p-4",
        tile.groups && (tv ? "col-span-2 md:col-span-3 lg:col-span-1" : "col-span-2 sm:col-span-3 lg:col-span-1"),
      )}
    >
      <p className={cn("flex items-center gap-2 text-muted-foreground", tv ? "text-[clamp(1rem,1.4vw,1.75rem)]" : "text-[0.82rem]")}>
        {alarm && <CircleAlert aria-hidden className={cn("size-[1em] shrink-0", tile.kind === "sla_breached" ? "text-destructive" : "text-warning")} />}
        <span className="truncate">{tile.label}</span>
      </p>
      {tile.groups ? (
        <PriorityBars groups={tile.groups} tv={tv} />
      ) : (
        <p
          data-testid="tile-value"
          className={cn(
            "mt-auto pt-2 leading-none font-semibold tracking-tight tabular-nums",
            tv ? "text-[clamp(3rem,6.5vw,8.5rem)]" : "text-[2.25rem]",
            tile.value === null && "text-muted-foreground",
            alarm && tile.kind === "sla_breached" && "text-destructive",
          )}
        >
          {tile.unit === "count" && tile.value !== null ? formatCount(tile.value) : formatValue(tile.unit, tile.value)}
        </p>
      )}
    </li>
  );
}

/** Open tickets per priority: a label, a bar in proportion and the count. */
function PriorityBars({ groups, tv }: { groups: { key: string; label: string; value: number }[]; tv: boolean }) {
  const max = Math.max(1, ...groups.map((g) => g.value));
  return (
    <ul className={cn("mt-auto grid pt-3", tv ? "gap-[clamp(0.5rem,0.9vw,1.1rem)] text-[clamp(1rem,1.5vw,1.9rem)]" : "gap-2 text-[0.85rem]")}>
      {groups.map((g) => (
        <li key={g.key} className="grid grid-cols-[5.5em_1fr_3ch] items-center gap-3">
          <span className="truncate">{g.label}</span>
          <span aria-hidden className="block h-[0.6em] min-w-0">
            {g.value > 0 && <span className="block h-full rounded-r-[4px] bg-(--series-1)" style={{ width: `${(g.value / max) * 100}%` }} />}
          </span>
          <span className="text-right font-semibold tabular-nums">{formatCount(g.value)}</span>
        </li>
      ))}
    </ul>
  );
}
