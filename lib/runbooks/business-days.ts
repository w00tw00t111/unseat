// Due dates for runbook tasks, counted in business days.
//
// A template says "order the laptop 9 business days before the start date".
// That's counted in the install's business calendar (the one SLAs use):
// weekends and holidays don't count. The task is then due at a time of day
// on that date: its own time if the template gives one (a cut-off at 17:00),
// otherwise the close of business that day.
//
// One exception: an offboarding task on the last day itself (offset 0) with no
// time is due at the runbook's cut-off, the exact moment access must end. So
// Urgent offboarding tasks are due at once, and a planned exit's access tasks
// at the chosen cut-off.
//
// Pure functions, like lib/sla/business-time.ts: every input is passed in.

import { zonedToUtc } from "@/lib/sla/business-time";
import { WEEKDAYS, timeToMinutes, type BusinessCalendar } from "@/lib/sla/calendar";

/** A calendar date with no time or zone, "2027-01-12". */
export type LocalDate = string;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
// A broken calendar (no open days at all) must not loop forever.
const MAX_STEPS = 366 * 5;

function parts(date: LocalDate): { year: number; month: number; day: number } {
  const m = DATE.exec(date);
  if (!m) throw new TypeError(`Not a date: ${date}`);
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

/** The date `days` calendar days later (negative: earlier). */
export function shiftDate(date: LocalDate, days: number): LocalDate {
  const { year, month, day } = parts(date);
  // Date.UTC rolls over months and years; only the date part is used.
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function openRanges(date: LocalDate, calendar: BusinessCalendar) {
  if (calendar.holidays.some((h) => h.date === date)) return [];
  const { year, month, day } = parts(date);
  return calendar.weeklyHours[WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]] ?? [];
}

/** Open that day: a working weekday that isn't a holiday. */
export function isBusinessDay(date: LocalDate, calendar: BusinessCalendar): boolean {
  return openRanges(date, calendar).length > 0;
}

/**
 * The date `offset` business days from `anchor` (negative: before it).
 * Offset 0 is the anchor itself, or the next business day when the anchor
 * falls on a closed day (a start date typed as a Sunday means Monday).
 */
export function addBusinessDays(anchor: LocalDate, offset: number, calendar: BusinessCalendar): LocalDate {
  let date = anchor;
  if (offset === 0) {
    for (let i = 0; !isBusinessDay(date, calendar); i++) {
      if (i > MAX_STEPS) throw new Error("This calendar has no open days");
      date = shiftDate(date, 1);
    }
    return date;
  }
  const step = Math.sign(offset);
  let left = Math.abs(offset);
  for (let i = 0; left > 0; i++) {
    if (i > MAX_STEPS) throw new Error("This calendar has no open days");
    date = shiftDate(date, step);
    if (isBusinessDay(date, calendar)) left--;
  }
  return date;
}

/** The instant the calendar's wall clock shows `time` ("17:00" or "17:00:00") on `date`. */
export function atLocalTime(date: LocalDate, time: string, calendar: BusinessCalendar): Date {
  const { year, month, day } = parts(date);
  return new Date(zonedToUtc(year, month, day, timeToMinutes(time), calendar.timezone));
}

/** Close of business on `date`: the end of its last open range (midnight on a closed day). */
export function closeOfDay(date: LocalDate, calendar: BusinessCalendar): Date {
  const ends = openRanges(date, calendar).map((r) => timeToMinutes(r.end));
  const { year, month, day } = parts(date);
  return new Date(zonedToUtc(year, month, day, ends.length ? Math.max(...ends) : 24 * 60, calendar.timezone));
}

export type TaskTiming = {
  kind: "onboarding" | "offboarding";
  anchorDate: LocalDate;
  offsetDays: number;
  /** The template's time of day, if any. */
  dueTime: string | null;
  /** Offboarding: the moment access must end. */
  cutoffAt: Date | null;
};

/** When a task is due (see the timing rules at the top of this file). */
export function taskDueAt(task: TaskTiming, calendar: BusinessCalendar): { dueDate: LocalDate; dueAt: Date } {
  const dueDate = addBusinessDays(task.anchorDate, task.offsetDays, calendar);
  if (task.dueTime) return { dueDate, dueAt: atLocalTime(dueDate, task.dueTime, calendar) };
  if (task.kind === "offboarding" && task.offsetDays === 0 && task.cutoffAt) return { dueDate, dueAt: task.cutoffAt };
  return { dueDate, dueAt: closeOfDay(dueDate, calendar) };
}
