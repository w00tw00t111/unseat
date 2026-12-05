// Horizontal bars with the label on the left and the value on the right.
// One series, so one colour; the numbers are always printed, so the bars
// never carry meaning through colour alone.
//
// The value sits in its own column, so every bar is drawn on the same track
// and its length is exactly proportional to its value (1 of 3 is a third).

import { formatCount } from "@/lib/reports/format";

export function BarList({ items, label }: { items: { key: string; label: string; value: number }[]; label: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul aria-label={label} className="grid gap-2">
      {items.map((item) => (
        <li key={item.key} className="grid grid-cols-[6.5rem_1fr_auto] items-center gap-3 text-[0.8rem]" title={`${item.label}: ${formatCount(item.value)}`}>
          <span className="truncate text-muted-foreground">{item.label}</span>
          <span aria-hidden className="block h-2.5 min-w-0">
            {item.value > 0 && (
              <span
                data-testid="bar"
                className="block h-full rounded-r-[4px] bg-[var(--series-1)] transition-[width] duration-300 ease-out"
                style={{ width: `${(item.value / max) * 100}%` }}
              />
            )}
          </span>
          <span className="min-w-[2.5ch] text-right font-medium tabular-nums">{formatCount(item.value)}</span>
        </li>
      ))}
    </ul>
  );
}
