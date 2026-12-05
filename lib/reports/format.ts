// Number formatting shared by the Reports page and its CSV export.

/** A duration in seconds, short and readable: "45m", "3.2h", "2.1d". */
export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "–";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = seconds / 60;
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const hours = minutes / 60;
  if (hours < 24) return `${hours < 10 ? hours.toFixed(1) : Math.round(hours)}h`;
  const days = hours / 24;
  return `${days < 10 ? days.toFixed(1) : Math.round(days)}d`;
}

/** A rate (0..1) as a whole percent, or a dash when there's nothing to divide by. */
export function formatPercent(rate: number | null): string {
  return rate === null ? "–" : `${Math.round(rate * 100)}%`;
}

/** US dollars: cents for normal amounts, more decimals for tiny AI costs. */
export function formatUsd(amount: number | null): string {
  if (amount === null) return "No price set";
  if (amount === 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatCount(n: number): string {
  return n.toLocaleString("en-US");
}

/** Hours with one decimal, for CSV columns (spreadsheets want numbers, not "3.2h"). */
export function hours(seconds: number | null): number | null {
  return seconds === null ? null : Math.round((seconds / 3600) * 100) / 100;
}

/**
 * Round axis ticks from 0 to at least `max`: steps of 1, 2 or 5 times a
 * power of ten, so the axis reads 0 / 5 / 10 / 15 rather than 0 / 3.7 / 7.4.
 */
export function niceTicks(max: number, target = 4): number[] {
  if (!(max > 0)) return [0, 1];
  const rough = max / target;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough) ?? 10 * power;
  const niceStep = Math.max(1, step);
  const ticks: number[] = [];
  for (let v = 0; v < max + niceStep; v += niceStep) {
    ticks.push(v);
    if (v >= max) break;
  }
  return ticks;
}

/** Any metric value in its unit, for labels, tiles and tooltips. Null (nothing to measure) is a dash. */
export function formatValue(unit: "count" | "duration" | "percent" | "usd", value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "–";
  switch (unit) {
    case "count":
      return formatCount(Math.round(value));
    case "duration":
      return formatDuration(value);
    case "percent":
      return formatPercent(value);
    case "usd":
      return formatUsd(value);
  }
}

/**
 * Axis ticks for any unit, from 0 to at least `max`, as values with labels.
 * Durations step in whole minutes, hours or days rather than seconds, so the
 * axis reads 0 / 2h / 4h / 6h; rates step in whole percents.
 */
export function axisTicks(unit: "count" | "duration" | "percent" | "usd", max: number): { value: number; label: string }[] {
  if (unit === "percent") {
    return niceTicks(Math.max(1, Math.min(100, Math.ceil(max * 100)))).map((p) => ({ value: p / 100, label: `${p}%` }));
  }
  if (unit === "duration") {
    const [size, suffix] = max >= 2 * 86_400 ? [86_400, "d"] : max >= 2 * 3600 ? [3600, "h"] : [60, "m"];
    return niceTicks(max / size).map((n) => ({ value: n * size, label: n === 0 ? "0" : `${n}${suffix}` }));
  }
  if (unit === "usd") {
    // Cents for small totals, whole dollars above $5.
    const cents = max < 5;
    return niceTicks(cents ? max * 100 : max).map((n) => ({ value: cents ? n / 100 : n, label: cents ? `$${(n / 100).toFixed(2)}` : `$${formatCount(n)}` }));
  }
  return niceTicks(max).map((n) => ({ value: n, label: n >= 10_000 ? `${Math.round(n / 1000)}K` : formatCount(n) }));
}

/** A chart bucket (YYYY-MM-DD, the start of a day, week or month) as a short or long label. */
export function formatBucket(bucket: string, interval: "day" | "week" | "month", long = false): string {
  const date = new Date(`${bucket}T00:00:00Z`);
  if (interval === "month") return date.toLocaleDateString("en", { month: long ? "long" : "short", year: "numeric", timeZone: "UTC" });
  const text = date.toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC", ...(long ? { year: "numeric" } : {}) });
  return interval === "week" && long ? `Week of ${text}` : text;
}

/** "Nov 5 – Dec 4, 2026" for two YYYY-MM-DD days (the year once when it's shared). */
export function formatDayRange(fromDay: string, toDay: string): string {
  const day = (d: string, year: boolean) =>
    new Date(`${d}T00:00:00Z`).toLocaleDateString("en", { month: "short", day: "numeric", ...(year && { year: "numeric" }), timeZone: "UTC" });
  if (fromDay === toDay) return day(fromDay, true);
  return `${day(fromDay, fromDay.slice(0, 4) !== toDay.slice(0, 4))} – ${day(toDay, true)}`;
}
