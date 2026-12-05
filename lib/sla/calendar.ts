// Business calendars: when the support team is working.
//
// SLA targets are counted in business minutes, so "4 hours" on a Friday
// afternoon can end on Monday morning. A calendar is a time zone, opening
// hours per weekday and a list of holidays. "24/7" is simply every day open
// from 00:00 to 24:00, so no special case is needed in the math.

import { z } from "zod";

/** Index matches Date.getUTCDay(): 0 = Sunday. */
export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** Monday first, the order people expect in an editor. */
export const WEEKDAYS_MONDAY_FIRST: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** "08:30" -> 510. "24:00" is allowed as the end of a day. */
export function timeToMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

const TimeSchema = z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, "Use 24-hour time, like 08:00");

export const TimeRangeSchema = z
  .object({ start: TimeSchema, end: TimeSchema })
  .refine((r) => timeToMinutes(r.start) < timeToMinutes(r.end), { message: "End must be after start" });
export type TimeRange = z.infer<typeof TimeRangeSchema>;

const DayHours = z.array(TimeRangeSchema).max(6).default([]);

export const WeeklyHoursSchema = z.object({
  mon: DayHours,
  tue: DayHours,
  wed: DayHours,
  thu: DayHours,
  fri: DayHours,
  sat: DayHours,
  sun: DayHours,
});
export type WeeklyHours = z.infer<typeof WeeklyHoursSchema>;

export const HolidaySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-25"),
  name: z.string().trim().max(80).optional(),
});
export type Holiday = z.infer<typeof HolidaySchema>;

export const CalendarSchema = z
  .object({
    timezone: z.string().refine(isValidTimeZone, "Unknown time zone"),
    weeklyHours: WeeklyHoursSchema,
    holidays: z.array(HolidaySchema).max(366).default([]),
  })
  // A calendar with no open hours would make every due date infinitely far
  // away, so it is refused when saved.
  .refine((c) => WEEKDAYS.some((d) => c.weeklyHours[d].length > 0), {
    message: "Open at least one day",
    path: ["weeklyHours"],
  });
export type BusinessCalendar = z.infer<typeof CalendarSchema>;

const ALL_DAY: TimeRange[] = [{ start: "00:00", end: "24:00" }];

export const ALWAYS_OPEN_HOURS: WeeklyHours = {
  mon: ALL_DAY,
  tue: ALL_DAY,
  wed: ALL_DAY,
  thu: ALL_DAY,
  fri: ALL_DAY,
  sat: ALL_DAY,
  sun: ALL_DAY,
};

/** Mon-Fri 08:00-17:00, the same default /setup seeds. */
export const OFFICE_HOURS: WeeklyHours = {
  mon: [{ start: "08:00", end: "17:00" }],
  tue: [{ start: "08:00", end: "17:00" }],
  wed: [{ start: "08:00", end: "17:00" }],
  thu: [{ start: "08:00", end: "17:00" }],
  fri: [{ start: "08:00", end: "17:00" }],
  sat: [],
  sun: [],
};

/**
 * How long one working day is, in minutes, so "1 day" in a target means one
 * working day of this calendar (540 for 08:00-17:00, 1440 for 24/7). When
 * days differ, the most common length wins (ties: the longer one).
 */
export function workingDayMinutes(hours: WeeklyHours): number {
  const counts = new Map<number, number>();
  for (const day of WEEKDAYS) {
    const total = hours[day].reduce((sum, r) => sum + timeToMinutes(r.end) - timeToMinutes(r.start), 0);
    if (total > 0) counts.set(total, (counts.get(total) ?? 0) + 1);
  }
  let best = 0;
  let bestCount = 0;
  for (const [length, count] of counts) {
    if (count > bestCount || (count === bestCount && length > best)) {
      best = length;
      bestCount = count;
    }
  }
  return best || 8 * 60;
}

export function isAlwaysOpen(hours: WeeklyHours): boolean {
  return WEEKDAYS.every((d) => hours[d].length === 1 && hours[d][0].start === "00:00" && hours[d][0].end === "24:00");
}

/** Reads a calendar row from the database leniently (old or partial JSON). */
export function parseCalendar(row: { timezone: string; weeklyHours: unknown; holidays: unknown }): BusinessCalendar {
  const parsed = CalendarSchema.safeParse(row);
  if (parsed.success) return parsed.data;
  // A broken row should never stop tickets from getting due dates: fall back
  // to office hours in the row's zone (or UTC) and keep going.
  return {
    timezone: isValidTimeZone(row.timezone) ? row.timezone : "UTC",
    weeklyHours: OFFICE_HOURS,
    holidays: [],
  };
}
