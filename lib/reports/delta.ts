// "Compared with the previous period": the date range of the same length
// just before the one on screen, and how a number moved between them.

import { addDays, startOfDay } from "./time";

/** The period of the same number of days just before fromDate..toDate (inclusive days). */
export function previousPeriod(fromDate: string, toDate: string, timeZone: string) {
  const days = Math.round((Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86_400_000) + 1;
  const prevFrom = addDays(fromDate, -days);
  return {
    days,
    fromDate: prevFrom,
    toDate: addDays(fromDate, -1),
    from: startOfDay(prevFrom, timeZone),
    to: startOfDay(fromDate, timeZone),
    label: days === 1 ? "previous day" : `previous ${days} days`,
  };
}

export type Change = { text: string | null; direction: "up" | "down" | "same" };

/**
 * How a number moved. Counts, times and money change by a percentage of the
 * old value; rates (0..1) change by percentage points, since "+50%" on a 2%
 * reopen rate would mislead. Null text when there's nothing fair to compare:
 * no old value, or an old count of 0 (any rise would be "infinite").
 */
export function change(current: number | null, previous: number | null, unit: "count" | "duration" | "percent" | "usd"): Change {
  if (current === null || previous === null) return { text: null, direction: "same" };
  if (unit === "percent") {
    const points = Math.round((current - previous) * 100);
    if (points === 0) return { text: "0 pts", direction: "same" };
    return { text: `${Math.abs(points)} ${Math.abs(points) === 1 ? "pt" : "pts"}`, direction: points > 0 ? "up" : "down" };
  }
  if (previous === 0) return current === 0 ? { text: "0%", direction: "same" } : { text: null, direction: "same" };
  const pct = Math.round(((current - previous) / previous) * 100);
  if (pct === 0) return { text: "0%", direction: "same" };
  return { text: `${Math.abs(pct)}%`, direction: pct > 0 ? "up" : "down" };
}
