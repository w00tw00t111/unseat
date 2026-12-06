// A metric per group as horizontal bars, largest first, with the value
// printed at the end of each row. One series, so one colour ("Other" is
// grey). Rates and times also say how many tickets (or runbooks) they're
// based on, so a 100% from two doesn't look like a 100% from two hundred.

import { formatValue } from "@/lib/reports/format";
import { OTHER_GROUP } from "@/lib/reports/groups";
import { countOf, type MetricUnit, type SampleNoun } from "@/lib/reports/catalog";
import { cn } from "@/lib/utils";

export type GroupRow = { key: string | null; label: string; value: number | null; n: number };

export function RankedBars({ groups, unit, label, noun = "ticket" }: { groups: GroupRow[]; unit: MetricUnit; label: string; noun?: SampleNoun }) {
  const max = Math.max(...groups.map((g) => g.value ?? 0), unit === "percent" ? 1 : 0) || 1;
  const showN = unit === "percent" || unit === "duration";
  return (
    <ul aria-label={label} className="grid gap-2.5">
      {groups.map((g) => {
        const other = g.key === OTHER_GROUP;
        const text = `${g.label}: ${formatValue(unit, g.value)}${showN ? ` (${countOf(g.n, noun)})` : ""}`;
        return (
          <li key={g.key ?? "(none)"} className="grid grid-cols-[minmax(6rem,11rem)_1fr_auto] items-center gap-3 text-[0.8rem]" title={text}>
            <span className="min-w-0">
              <span className={cn("block truncate", (g.key === null || other) && "text-muted-foreground")}>{g.label}</span>
              {showN && <span className="block text-[0.7rem] text-muted-foreground tabular-nums">{countOf(g.n, noun)}</span>}
            </span>
            <span aria-hidden className="block h-3 min-w-0">
              {g.value !== null && g.value > 0 && (
                <span
                  data-testid="bar"
                  className="block h-full rounded-r-[4px] transition-[width] duration-300 ease-out motion-reduce:transition-none"
                  style={{ width: `${(g.value / max) * 100}%`, background: other ? "var(--series-other)" : "var(--series-1)" }}
                />
              )}
            </span>
            <span className="min-w-[3ch] text-right font-medium tabular-nums">{formatValue(unit, g.value)}</span>
          </li>
        );
      })}
    </ul>
  );
}
