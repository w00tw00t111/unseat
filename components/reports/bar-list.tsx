// Horizontal bars with the label on the left and the value at the tip.
// One series, so one colour; the numbers are always printed, so the bars
// never carry meaning through colour alone.

import { formatCount } from "@/lib/reports/format";

export function BarList({ items, label }: { items: { key: string; label: string; value: number }[]; label: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul aria-label={label} className="grid gap-2">
      {items.map((item) => (
        <li key={item.key} className="grid grid-cols-[6.5rem_1fr] items-center gap-3 text-[0.8rem]" title={`${item.label}: ${formatCount(item.value)}`}>
          <span className="truncate text-muted-foreground">{item.label}</span>
          <span className="flex min-w-0 items-center gap-2">
            {item.value > 0 && (
              <span
                aria-hidden
                className="h-2.5 rounded-r-[4px] bg-[var(--series-1)] transition-[width] duration-300 ease-out"
                style={{ width: `calc(${(item.value / max) * 100}% - 2.5rem)` }}
              />
            )}
            <span className="font-medium tabular-nums">{formatCount(item.value)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
