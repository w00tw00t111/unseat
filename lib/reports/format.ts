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
