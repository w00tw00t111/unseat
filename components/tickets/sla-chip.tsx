// The SLA countdown in the ticket header and the inbox.
//
// Computed on the server at read time (lib/sla/state.ts), never written, so
// it's exact on every load. It doesn't tick in the browser: a live counter
// would be one more thing moving on a dense screen, and the time it shows
// ("due in 42m") is already relative to when the page was loaded.
//
// Green while on track, amber from 75 percent of the target, red once it's
// overdue. Colour is never the only signal: the words say it too.

import { AlarmClock, CircleCheck, CirclePause, Timer } from "lucide-react";
import type { SlaClockDto, SlaStateDto } from "@/lib/sla/state";
import { cn } from "@/lib/utils";
import { fullDate } from "./format";
import { TARGET_LABEL, coarseDuration, shortDuration } from "./sla-format";

const CHIP = "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-[0.75rem] font-medium leading-none whitespace-nowrap tabular-nums";

const TONE_STYLE: Record<SlaStateDto["tone"], string> = {
  ok: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  breached: "bg-destructive/10 text-destructive dark:bg-destructive/15",
  paused: "border bg-card text-muted-foreground",
  met: "border bg-card text-muted-foreground",
  none: "",
};

/** "First response due in 42m", "Resolution overdue by 2h". */
function headline(sla: SlaStateDto): string | null {
  const next = sla.next;
  if (next && next.remainingMs !== null) {
    const name = TARGET_LABEL[next.kind];
    return next.remainingMs > 0 ? `${name} due in ${shortDuration(next.remainingMs)}` : `${name} overdue by ${shortDuration(next.remainingMs)}`;
  }
  if (sla.tone === "paused") return "SLA paused";
  if (sla.tone === "breached") {
    const missed = [sla.firstResponse, sla.resolution].find((c) => c.status === "missed");
    return missed ? `${TARGET_LABEL[missed.kind]} missed` : "SLA missed";
  }
  if (sla.tone === "met") return "SLA met";
  return null;
}

function clockLine(clock: SlaClockDto, timeZone: string): string {
  const name = TARGET_LABEL[clock.kind];
  if (!clock.dueAt) return `${name}: no target`;
  const due = fullDate(clock.dueAt, timeZone);
  switch (clock.status) {
    case "met":
      return `${name}: met (due ${due})`;
    case "missed":
      return `${name}: met late (was due ${due})`;
    case "paused":
      return `${name}: paused (was due ${due})`;
    case "breached":
      return `${name}: overdue since ${due}`;
    case "warning":
      return `${name}: due ${due}, over 75% of the target used`;
    default:
      return `${name}: due ${due}`;
  }
}

function Icon({ tone }: { tone: SlaStateDto["tone"] }) {
  const className = "size-3.5";
  if (tone === "paused") return <CirclePause aria-hidden className={className} />;
  if (tone === "met") return <CircleCheck aria-hidden className={className} />;
  if (tone === "breached") return <AlarmClock aria-hidden className={className} />;
  return <Timer aria-hidden className={className} />;
}

/** Header chip. `policyName` is shown in the tooltip, with both clocks. */
export function SlaChip({ sla, timeZone, policyName }: { sla: SlaStateDto; timeZone: string; policyName?: string | null }) {
  const text = headline(sla);
  if (!text) return null;
  const details = [
    policyName ? `SLA policy: ${policyName}` : null,
    clockLine(sla.firstResponse, timeZone),
    clockLine(sla.resolution, timeZone),
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <span className={cn(CHIP, TONE_STYLE[sla.tone])} title={details} data-sla-tone={sla.tone} data-testid="sla-chip">
      <Icon tone={sla.tone} />
      {text}
      <span className="sr-only">. {details.replaceAll("\n", ". ")}</span>
    </span>
  );
}

const CELL_TONE: Record<SlaStateDto["tone"], string> = {
  ok: "text-success",
  warning: "text-warning font-medium",
  breached: "text-destructive font-medium",
  paused: "text-muted-foreground",
  met: "text-muted-foreground",
  none: "text-muted-foreground",
};

/** Compact inbox cell: "42m", "12m late", "Paused", "Met". */
export function SlaCell({ sla, timeZone }: { sla: SlaStateDto; timeZone: string }) {
  const next = sla.next;
  let text = "";
  if (next && next.remainingMs !== null) text = next.remainingMs > 0 ? shortDuration(next.remainingMs) : `${shortDuration(next.remainingMs)} late`;
  else if (sla.tone === "paused") text = "Paused";
  else if (sla.tone === "breached") text = "Missed";
  else if (sla.tone === "met") text = "Met";
  if (!text) return <span className="text-muted-foreground" aria-label="No SLA">–</span>;
  const title = [clockLine(sla.firstResponse, timeZone), clockLine(sla.resolution, timeZone)].join("\n");
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap tabular-nums", CELL_TONE[sla.tone])} title={title} data-sla-tone={sla.tone}>
      {next ? <Icon tone={sla.tone} /> : null}
      {next && <span className="sr-only">{TARGET_LABEL[next.kind]} {(next.remainingMs ?? 0) > 0 ? "due in" : "overdue by"} </span>}
      {next && (next.remainingMs ?? 0) <= 0 ? coarseDuration(next.remainingMs ?? 0) : text}
      {next && (next.remainingMs ?? 0) <= 0 && <span aria-hidden> late</span>}
    </span>
  );
}
