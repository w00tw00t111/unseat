// "Mon–Fri 08:00–17:00", "Mon–Thu 09:00–17:00, Fri 09:00–14:00", "24/7".

import { WEEKDAYS_MONDAY_FIRST, isAlwaysOpen, type Weekday, type WeeklyHours } from "@/lib/sla/calendar";

export const DAY_SHORT: Record<Weekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
export const DAY_LONG: Record<Weekday, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

export function hoursSummary(hours: WeeklyHours): string {
  if (isAlwaysOpen(hours)) return "24/7";
  const label = (day: Weekday) => hours[day].map((r) => `${r.start}–${r.end}`).join(", ");
  // Runs of neighbouring days with the same hours.
  const runs: { from: Weekday; to: Weekday; text: string }[] = [];
  for (const day of WEEKDAYS_MONDAY_FIRST) {
    const text = label(day);
    const last = runs[runs.length - 1];
    if (last && last.text === text) last.to = day;
    else runs.push({ from: day, to: day, text });
  }
  const open = runs.filter((r) => r.text);
  if (open.length === 0) return "Closed every day";
  return open.map((r) => `${DAY_SHORT[r.from]}${r.from === r.to ? "" : `–${DAY_SHORT[r.to]}`} ${r.text}`).join(", ");
}
