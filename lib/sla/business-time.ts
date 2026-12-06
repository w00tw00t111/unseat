// Business-time math for SLA due dates.
//
// "First response within 4 business hours" means 4 hours of the support
// team's opening hours, in their time zone, skipping weekends and holidays,
// and skipping any time the ticket was paused (waiting on the requester).
//
// The approach is deliberately simple: walk the calendar one local day at a
// time, turn each day's opening hours into real instants (UTC), and count.
// Time zones and daylight saving come from the built-in Intl API, so no date
// library is needed. All functions are pure: the caller passes every input,
// including "now", which keeps them easy to test.

import { WEEKDAYS, timeToMinutes, type BusinessCalendar } from "./calendar";

/** A span of real time, in epoch milliseconds. `end` is exclusive. */
export type Interval = { start: number; end: number };

/** Paused spans, as Dates. Each must be closed (an end in the past or now). */
export type Pause = { from: Date; to: Date };

// Five years of days. A real calendar finds its answer within days; this only
// stops a broken calendar (no open hours at all) from looping forever.
const MAX_DAYS = 366 * 5;
const MINUTE = 60_000;

// --- Time zone helpers (Intl) ----------------------------------------------

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

type WallTime = { year: number; month: number; day: number; hour: number; minute: number; second: number };

/** What a wall clock in `timeZone` shows at instant `ms`. */
function wallTime(ms: number, timeZone: string): WallTime {
  const out: Record<string, number> = {};
  for (const part of formatter(timeZone).formatToParts(new Date(ms))) {
    if (part.type !== "literal") out[part.type] = Number(part.value);
  }
  return {
    year: out.year,
    month: out.month,
    day: out.day,
    // Some engines print midnight as 24 even with h23.
    hour: out.hour === 24 ? 0 : out.hour,
    minute: out.minute,
    second: out.second,
  };
}

/** How far the zone's wall clock is ahead of UTC at instant `ms`. */
function zoneOffset(ms: number, timeZone: string): number {
  const w = wallTime(ms, timeZone);
  const wallAsUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return wallAsUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant when the zone's wall clock shows `minutes` past midnight on
 * the given local date. `minutes` may be 1440 (24:00, the next midnight).
 *
 * Two passes, because the offset can differ between the guess and the
 * answer around a daylight-saving switch. A wall time that doesn't exist (in
 * the spring-forward gap) lands next to the gap, which is fine for opening
 * hours.
 */
export function zonedToUtc(year: number, month: number, day: number, minutes: number, timeZone: string): number {
  const wall = Date.UTC(year, month - 1, day, 0, minutes);
  const first = wall - zoneOffset(wall, timeZone);
  return wall - zoneOffset(first, timeZone);
}

/** "2026-12-25" for a local date. */
function dateKey(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// --- Open intervals ----------------------------------------------------------

/**
 * Every open span of the calendar, in order, starting with the local day that
 * contains `fromMs`. Yields forever (callers stop when they have enough).
 */
function* openIntervals(fromMs: number, calendar: BusinessCalendar): Generator<Interval> {
  const holidays = new Set(calendar.holidays.map((h) => h.date));
  const start = wallTime(fromMs, calendar.timezone);

  for (let i = 0; i < MAX_DAYS; i++) {
    // Date.UTC rolls over months and years for us; only the date matters here.
    const date = new Date(Date.UTC(start.year, start.month - 1, start.day + i));
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    const day = date.getUTCDate();
    if (holidays.has(dateKey(year, month, day))) continue;

    const ranges = calendar.weeklyHours[WEEKDAYS[date.getUTCDay()]] ?? [];
    for (const range of mergeRanges(ranges)) {
      yield {
        start: zonedToUtc(year, month, day, range.start, calendar.timezone),
        end: zonedToUtc(year, month, day, range.end, calendar.timezone),
      };
    }
  }
  throw new Error("This calendar has no open hours");
}

/** Sorted, non-overlapping minute ranges, so overlapping input never counts twice. */
function mergeRanges(ranges: { start: string; end: string }[]): { start: number; end: number }[] {
  const sorted = ranges
    .map((r) => ({ start: timeToMinutes(r.start), end: timeToMinutes(r.end) }))
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else merged.push({ ...r });
  }
  return merged;
}

/** `interval` minus every pause: the parts of it that count. */
function withoutPauses(interval: Interval, pauses: Interval[]): Interval[] {
  let pieces = [interval];
  for (const p of pauses) {
    const next: Interval[] = [];
    for (const piece of pieces) {
      if (p.end <= piece.start || p.start >= piece.end) {
        next.push(piece);
        continue;
      }
      if (p.start > piece.start) next.push({ start: piece.start, end: p.start });
      if (p.end < piece.end) next.push({ start: p.end, end: piece.end });
    }
    pieces = next;
  }
  return pieces;
}

function toIntervals(pauses: Pause[]): Interval[] {
  return pauses
    .map((p) => ({ start: p.from.getTime(), end: p.to.getTime() }))
    .filter((p) => {
      if (!Number.isFinite(p.start) || !Number.isFinite(p.end)) throw new TypeError("Pauses need a start and an end");
      return p.end > p.start;
    });
}

// --- Public API ------------------------------------------------------------

/**
 * The instant `minutes` business minutes after `start`.
 *
 * A start outside opening hours begins counting when the calendar next
 * opens: 60 minutes from Saturday noon is Monday 09:00 in a 08:00 calendar.
 * Paused spans don't count.
 */
export function addBusinessMinutes(
  start: Date,
  minutes: number,
  calendar: BusinessCalendar,
  pauses: Pause[] = [],
): Date {
  if (!(minutes > 0)) return new Date(start);
  const paused = toIntervals(pauses);
  let remaining = minutes * MINUTE;
  const from = start.getTime();

  for (const open of openIntervals(from, calendar)) {
    if (open.end <= from) continue;
    for (const piece of withoutPauses({ start: Math.max(open.start, from), end: open.end }, paused)) {
      const length = piece.end - piece.start;
      if (remaining <= length) return new Date(piece.start + remaining);
      remaining -= length;
    }
  }
  // openIntervals throws first when the calendar never opens.
  throw new Error("unreachable");
}

/**
 * Business minutes between two instants (0 when `to` is not after `from`).
 * May be fractional; round for display.
 */
export function businessMinutesBetween(from: Date, to: Date, calendar: BusinessCalendar, pauses: Pause[] = []): number {
  const a = from.getTime();
  const b = to.getTime();
  if (!(b > a)) return 0;
  const paused = toIntervals(pauses);
  let total = 0;

  for (const open of openIntervals(a, calendar)) {
    if (open.start >= b) break;
    if (open.end <= a) continue;
    for (const piece of withoutPauses({ start: Math.max(open.start, a), end: Math.min(open.end, b) }, paused)) {
      total += piece.end - piece.start;
    }
  }
  return total / MINUTE;
}

/** Whether the calendar is open at `instant` (for "outside business hours" hints). */
export function isOpenAt(instant: Date, calendar: BusinessCalendar): boolean {
  const t = instant.getTime();
  for (const open of openIntervals(t, calendar)) {
    if (open.start > t) return false;
    if (open.end > t) return true;
  }
  return false;
}
