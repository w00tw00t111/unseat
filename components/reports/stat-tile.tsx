// One headline number: a label, the value, and a line of context under it.
// Optionally: what the number means (help), how it moved since the previous
// period (delta), and a meter for a percentage.

import { ArrowDown, ArrowUp } from "lucide-react";
import { MetricHelp } from "@/components/reports/metric-help";
import { cn } from "@/lib/utils";

export type Delta = {
  /** The change, e.g. "12%" or "3h", already formatted; null when there's nothing to compare. */
  text: string | null;
  direction: "up" | "down" | "same";
  /** Whether up is good (green), bad (red), or neither (no colour). */
  good: "up" | "down" | null;
  /** What it's compared with, e.g. "previous 30 days". */
  against: string;
};

export function StatTile({
  label,
  value,
  detail,
  help,
  delta,
  meter,
  testId,
  className,
}: {
  label: string;
  value: string;
  detail?: React.ReactNode;
  help?: string;
  delta?: Delta;
  /** A share from 0 to 1, drawn as a bar under the value. */
  meter?: number | null;
  testId?: string;
  className?: string;
}) {
  return (
    <div data-testid={testId} className={cn("min-w-0 rounded-xl border bg-card px-4 py-3.5", className)}>
      <div className="flex items-center gap-1.5">
        <p className="truncate text-[0.78rem] text-muted-foreground">{label}</p>
        {help && <MetricHelp label={label} help={help} />}
      </div>
      <p className="mt-1 text-[1.65rem] leading-none font-semibold tracking-tight tabular-nums">{value}</p>
      {meter !== undefined && meter !== null && (
        <div aria-hidden className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-secondary">
          <div className="h-full rounded-full bg-(--series-1)" style={{ width: `${Math.max(0, Math.min(1, meter)) * 100}%` }} />
        </div>
      )}
      {delta && <DeltaLine delta={delta} />}
      {detail && <p className="mt-1.5 truncate text-[0.75rem] text-muted-foreground">{detail}</p>}
    </div>
  );
}

function DeltaLine({ delta }: { delta: Delta }) {
  if (delta.text === null) {
    // Up to two lines: cut to one, the sentence lost the period it names.
    return <p className="mt-2 line-clamp-2 text-[0.75rem] text-muted-foreground">Nothing to compare with the {delta.against}</p>;
  }
  if (delta.direction === "same") {
    return <p className="mt-2 truncate text-[0.75rem] text-muted-foreground">Same as the {delta.against}</p>;
  }
  const tone = delta.good === null ? "text-muted-foreground" : delta.good === delta.direction ? "text-success" : "text-destructive";
  const Arrow = delta.direction === "up" ? ArrowUp : ArrowDown;
  return (
    <p data-testid="delta" className="mt-2 flex min-w-0 items-center gap-1 text-[0.75rem]">
      <span className={cn("inline-flex shrink-0 items-center gap-0.5 font-medium tabular-nums", tone)}>
        <Arrow aria-hidden className="size-3" />
        <span className="sr-only">{delta.direction === "up" ? "Up" : "Down"} </span>
        {delta.text}
      </span>
      {/* On a phone the page says once what the arrows compare with. */}
      <span className="sr-only truncate text-muted-foreground sm:not-sr-only">vs the {delta.against}</span>
    </p>
  );
}
