// Horizontal bars with the label on the left and the value on the right.
// One series, so one colour; the numbers are always printed, so the bars
// never carry meaning through colour alone.
//
// The value sits in its own column, so every bar is drawn on the same track
// and its length is exactly proportional to its value (1 of 3 is a third).
// A row with an `href` links its value to the matching tickets in the inbox.

import Link from "next/link";
import { formatCount } from "@/lib/reports/format";

export type BarItem = { key: string; label: string; value: number; href?: string | null; hrefLabel?: string };

export function BarList({ items, label, labelWidth = "6.5rem" }: { items: BarItem[]; label: string; labelWidth?: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul aria-label={label} className="grid gap-2">
      {items.map((item) => (
        <li
          key={item.key}
          className="grid items-center gap-3 text-[0.8rem]"
          style={{ gridTemplateColumns: `${labelWidth} 1fr auto` }}
          title={`${item.label}: ${formatCount(item.value)}`}
        >
          <span className="truncate text-muted-foreground">{item.label}</span>
          <span aria-hidden className="block h-2.5 min-w-0">
            {item.value > 0 && (
              <span
                data-testid="bar"
                className="block h-full rounded-r-[4px] bg-[var(--series-1)] transition-[width] duration-300 ease-out motion-reduce:transition-none"
                style={{ width: `${(item.value / max) * 100}%` }}
              />
            )}
          </span>
          <span className="min-w-[2.5ch] text-right font-medium tabular-nums">
            {item.href && item.value > 0 ? (
              <Link href={item.href} aria-label={item.hrefLabel} className="text-link underline-offset-2 hover:underline">
                {formatCount(item.value)}
              </Link>
            ) : (
              formatCount(item.value)
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
