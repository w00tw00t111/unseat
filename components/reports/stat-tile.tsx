// One headline number: a label, the value, and a line of context under it.

import { cn } from "@/lib/utils";

export function StatTile({
  label,
  value,
  detail,
  testId,
  className,
}: {
  label: string;
  value: string;
  detail?: React.ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <div data-testid={testId} className={cn("min-w-0 rounded-xl border bg-card px-4 py-3.5", className)}>
      <p className="truncate text-[0.78rem] text-muted-foreground">{label}</p>
      <p className="mt-1 text-[1.65rem] leading-none font-semibold tracking-tight tabular-nums">{value}</p>
      {detail && <p className="mt-2 truncate text-[0.75rem] text-muted-foreground">{detail}</p>}
    </div>
  );
}
