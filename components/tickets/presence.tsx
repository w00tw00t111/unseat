"use client";

// Who else has this ticket open, and who is writing on it.
//
// PresenceProvider sends a small "I'm here" beat to the server every few
// seconds while the tab is visible, and at once when you start or stop
// writing. The answer feeds three things: the eye next to the ticket number
// (PresenceEye), the "is writing a reply too" line under the reply box, and
// the "replied since you opened this" bar with its check before Send
// (PresenceComposerNotice and usePresence in reply-box.tsx).
//
// Presence is a hint, never a lock: if the beat fails, the eye says so and
// everything else works as before.

import { Popover } from "@base-ui/react/popover";
import { Eye, EyeOff, PenLine } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  durationText,
  presenceSummary,
  stateText,
  type BeatResult,
  type NewerActivity,
  type PresencePerson,
  type PresenceState,
} from "@/lib/tickets/presence-view";
import { cn } from "@/lib/utils";
import { Initial } from "./initial";

type PresenceValue = {
  others: PresencePerson[];
  newer: NewerActivity | null;
  /** The server's time at the last beat. */
  now: string;
  /** False until the first beat lands, and after a failed one. */
  live: boolean;
  mine: PresenceState;
  setMine: (state: PresenceState) => void;
  /** Beat now, e.g. after "Show it" loaded the new messages. */
  beatNow: () => void;
};

const PresenceContext = createContext<PresenceValue | null>(null);

/** The presence on this ticket, or null outside a ticket page (the reply box then works alone). */
export function usePresence(): PresenceValue | null {
  return useContext(PresenceContext);
}

/** Slowest retry after failures, so a server that is down isn't asked every few seconds. */
const MAX_BACKOFF_MS = 60_000;
/** A beat that hasn't answered by then is dropped, so one stuck request can't stop the loop. */
const BEAT_TIMEOUT_MS = 8_000;

export function PresenceProvider({
  number,
  seenMessageId,
  intervalMs,
  children,
}: {
  number: number;
  /** The newest message this page shows: anything after it is "new since you opened". */
  seenMessageId: string | null;
  intervalMs: number;
  children: ReactNode;
}) {
  const [data, setData] = useState<BeatResult>({ now: new Date().toISOString(), others: [], newer: null });
  const [live, setLive] = useState(false);
  const [mine, setMineState] = useState<PresenceState>("viewing");

  // The loop reads these when it fires, so a change never restarts it.
  const mineRef = useRef<PresenceState>("viewing");
  const seenRef = useRef(seenMessageId);
  const beatRef = useRef<() => void>(() => {});

  useEffect(() => {
    const url = `/api/tickets/${number}/presence`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    let again = false;
    let failures = 0;
    let stopped = false;

    const schedule = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(beat, ms);
    };

    async function beat() {
      if (stopped) return;
      // A hidden tab stops beating and lapses after 30 seconds; it beats
      // again the moment it is visible (below).
      if (document.visibilityState === "hidden") return;
      if (inFlight) {
        again = true;
        return;
      }
      inFlight = true;
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ state: mineRef.current, seenMessageId: seenRef.current }),
          cache: "no-store",
          signal: AbortSignal.timeout(BEAT_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`presence ${response.status}`);
        const result = (await response.json()) as BeatResult;
        if (!stopped) {
          setData(result);
          setLive(true);
        }
        failures = 0;
      } catch {
        failures += 1;
        if (!stopped) setLive(false);
      } finally {
        inFlight = false;
      }
      if (stopped) return;
      if (again) {
        again = false;
        schedule(0);
      } else {
        schedule(failures ? Math.min(intervalMs * 2 ** failures, MAX_BACKOFF_MS) : intervalMs);
      }
    }

    beatRef.current = () => schedule(0);
    const onVisible = () => {
      if (document.visibilityState === "visible") schedule(0);
    };
    // Closing the tab or leaving the site: take this person off at once.
    const leave = () => navigator.sendBeacon?.(`${url}?leave=1`);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pagehide", leave);
    schedule(0);

    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pagehide", leave);
      // Moving to another page inside the app doesn't fire pagehide.
      void fetch(`${url}?leave=1`, { method: "POST", keepalive: true }).catch(() => {});
    };
  }, [number, intervalMs]);

  // The page shows newer messages (Show it, or your own send): judge "new"
  // from there, and ask again now rather than in a few seconds.
  useEffect(() => {
    if (seenRef.current === seenMessageId) return;
    seenRef.current = seenMessageId;
    setData((d) => ({ ...d, newer: null }));
    beatRef.current();
  }, [seenMessageId]);

  const setMine = useCallback((state: PresenceState) => {
    if (mineRef.current === state) return;
    mineRef.current = state;
    setMineState(state);
    beatRef.current();
  }, []);
  const beatNow = useCallback(() => beatRef.current(), []);

  const value = useMemo<PresenceValue>(
    () => ({ others: data.others, newer: data.newer, now: data.now, live, mine, setMine, beatNow }),
    [data, live, mine, setMine, beatNow],
  );
  return <PresenceContext.Provider value={value}>{children}</PresenceContext.Provider>;
}

const TONE = {
  alone: "text-muted-foreground",
  viewing: "bg-link/10 text-link",
  writing: "bg-warning-soft text-warning",
} as const;

/**
 * The eye next to the ticket number: grey when only you have the ticket open,
 * blue with a count when others are viewing, amber with a pen and a name when
 * someone is writing. Opens a list of who is here.
 */
export function PresenceEye() {
  const presence = usePresence();
  if (!presence) return null;
  const { others, now, live } = presence;
  const summary = presenceSummary(others);
  const Icon = !live && others.length === 0 ? EyeOff : summary.tone === "writing" ? PenLine : Eye;
  const title = live ? summary.title : "Can't check who else has this ticket open right now";

  return (
    <>
      <Popover.Root>
        <Popover.Trigger
          aria-label={title}
          title={title}
          data-presence={live ? "live" : "off"}
          data-tone={summary.tone}
          className={cn(
            // Small on screen, with a 44px tap area around it on phones.
            "relative inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-1.5 font-sans text-[0.75rem] font-medium whitespace-nowrap transition-colors duration-150 outline-none after:absolute after:-inset-2.5 focus-visible:outline-2 focus-visible:outline-ring sm:after:inset-0",
            TONE[summary.tone],
            summary.tone === "alone" && "hover:text-foreground data-popup-open:text-foreground",
          )}
        >
          {summary.tone === "writing" && (
            <span aria-hidden className="size-1.5 rounded-full bg-current motion-safe:animate-pulse" />
          )}
          <Icon aria-hidden className="size-3.5" />
          {summary.label && <span className="max-w-[16rem] truncate">{summary.label}</span>}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side="bottom" align="start" sideOffset={6} className="isolate z-50">
            <Popover.Popup className="w-72 max-w-[calc(100vw-2rem)] origin-(--transform-origin) rounded-lg bg-popover p-3 text-[0.8rem] leading-snug text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
              <Popover.Title className="font-medium">On this ticket now</Popover.Title>
              {others.length === 0 ? (
                <Popover.Description className="mt-1 text-muted-foreground">
                  {live
                    ? "Only you. Teammates show here a few seconds after they open it."
                    : "Can't reach the server to check. Replies and changes still work."}
                </Popover.Description>
              ) : (
                <ul className="mt-2 space-y-2">
                  {others.map((person) => (
                    <li key={person.userId} className="flex items-center gap-2.5">
                      <Initial name={person.name} />
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{person.name}</span>
                        <span className={cn("block", person.state === "viewing" ? "text-muted-foreground" : "text-warning")}>
                          {stateText(person.state)} · {durationText(person.since, now)}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {/* Screen readers hear when someone starts or stops writing, not every viewer coming and going. */}
      <span role="status" aria-live="polite" className="sr-only">
        {summary.tone === "writing" ? summary.label : ""}
      </span>
    </>
  );
}
