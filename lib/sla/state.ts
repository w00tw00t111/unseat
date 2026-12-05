// A ticket's SLA state for display, computed from its stored columns.
//
// Ticket pages and the inbox call this on every read (no writes), so the
// countdown is exact even when the background sweep hasn't run yet. The
// result is plain JSON, safe to hand to client components.

import { nextClock, slaClockState, type ClockStatus, type SlaTargetKind } from "./clock";

/** The ticket columns SLA display needs. */
export type SlaColumns = {
  status: string;
  slaPolicyId: string | null;
  firstResponseAt: Date | null;
  firstResponseDueAt: Date | null;
  firstResponseWarnAt: Date | null;
  firstResponseBreached: boolean;
  resolvedAt: Date | null;
  resolutionDueAt: Date | null;
  resolutionWarnAt: Date | null;
  resolutionBreached: boolean;
  slaPausedAt: Date | null;
};

export type SlaClockDto = {
  kind: SlaTargetKind;
  status: ClockStatus;
  /** ISO time the target is due, or null without a target. */
  dueAt: string | null;
  /** Real milliseconds left when the read happened (negative = overdue). */
  remainingMs: number | null;
};

export type SlaStateDto = {
  firstResponse: SlaClockDto;
  resolution: SlaClockDto;
  /** The ticking clock due soonest, for the chip and the inbox column. Null when nothing ticks. */
  next: SlaClockDto | null;
  paused: boolean;
  /** Drives the chip colour: the ticking clock's state, else how it ended. */
  tone: "none" | "ok" | "warning" | "breached" | "paused" | "met";
};

export function slaState(t: SlaColumns, now: Date): SlaStateDto {
  const paused = t.slaPausedAt !== null;
  const resolvedNow = t.status === "resolved";
  // Closed without ever being resolved stops the clock without meeting it.
  const resolutionStopped = t.status === "closed" && !t.resolvedAt;

  const first = slaClockState(
    { dueAt: t.firstResponseDueAt, warnAt: t.firstResponseWarnAt, metAt: t.firstResponseAt, paused, breached: t.firstResponseBreached },
    now,
  );
  const resolution = resolutionStopped
    ? { status: "none" as const, dueAt: null, remainingMs: null }
    : slaClockState(
        {
          dueAt: t.resolutionDueAt,
          warnAt: t.resolutionWarnAt,
          metAt: resolvedNow || t.status === "closed" ? t.resolvedAt : null,
          paused,
          breached: t.resolutionBreached,
        },
        now,
      );

  const toDto = (kind: SlaTargetKind, s: typeof first): SlaClockDto => ({
    kind,
    status: s.status,
    dueAt: s.dueAt ? s.dueAt.toISOString() : null,
    remainingMs: s.remainingMs,
  });
  const firstResponse = toDto("first_response", first);
  const resolutionDto = toDto("resolution", resolution);
  const next = nextClock([
    { kind: "first_response" as const, state: first, dto: firstResponse },
    { kind: "resolution" as const, state: resolution, dto: resolutionDto },
  ]);

  // The chip follows the clock that's ticking; once nothing ticks it shows
  // how the ticket did (a late answer stays visible as "missed").
  const statuses = [first.status, resolution.status];
  let tone: SlaStateDto["tone"];
  if (next) tone = next.state.status === "running" ? "ok" : next.state.status === "warning" ? "warning" : "breached";
  else if (paused && statuses.includes("paused")) tone = "paused";
  else if (statuses.includes("missed")) tone = "breached";
  else if (statuses.includes("met")) tone = "met";
  else tone = "none";

  return { firstResponse, resolution: resolutionDto, next: next?.dto ?? null, paused, tone };
}
