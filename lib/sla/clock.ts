// SLA clocks: due dates and what state a target is in right now.
//
// A ticket has two clocks: first response and resolution. Each has a due
// date (when 100 percent of the target has passed) and a warning point (75
// percent), both in business time and both pushed back by paused time.
//
// slaClockState is computed on every read, so the UI is always exact even if
// the background sweep hasn't run yet. Only the sweep *writes* warnings and
// breaches (Rule 5).

import { addBusinessMinutes, type Pause } from "./business-time";
import type { BusinessCalendar } from "./calendar";

/** Warnings fire when this share of the target has passed. */
export const WARNING_SHARE = 0.75;

export const SLA_TARGET_KINDS = ["first_response", "resolution"] as const;
export type SlaTargetKind = (typeof SLA_TARGET_KINDS)[number];

export type DueDates = { dueAt: Date; warnAt: Date };

/**
 * When a clock that started at `start` is due, and when it should warn.
 * `pauses` must be closed spans (a running pause is handled by the caller:
 * the ticket shows "Paused" and the due date moves when it resumes).
 */
export function computeDueDates(start: Date, minutes: number, calendar: BusinessCalendar, pauses: Pause[] = []): DueDates {
  return {
    dueAt: addBusinessMinutes(start, minutes, calendar, pauses),
    warnAt: addBusinessMinutes(start, minutes * WARNING_SHARE, calendar, pauses),
  };
}

export type ClockStatus =
  | "none" // no target for this clock
  | "running" // under 75 percent
  | "warning" // 75 percent or more, not yet due
  | "breached" // past due, not met
  | "paused" // waiting on the requester
  | "met" // met on time
  | "missed"; // met, but late

export type ClockState = {
  status: ClockStatus;
  dueAt: Date | null;
  /** Real milliseconds until due (negative when overdue); null when not ticking. */
  remainingMs: number | null;
};

export type ClockInput = {
  dueAt: Date | null;
  warnAt: Date | null;
  /** When the clock was met: first public reply, or resolved. */
  metAt: Date | null;
  /** The ticket is pending right now. */
  paused: boolean;
  /** Set by the sweep. Kept even if a later change moves the due date. */
  breached?: boolean;
};

/** The state of one clock at `now`. Pure; never writes. */
export function slaClockState(input: ClockInput, now: Date): ClockState {
  const { dueAt, warnAt, metAt, paused } = input;
  if (!dueAt) return { status: "none", dueAt: null, remainingMs: null };
  if (metAt) return { status: metAt.getTime() <= dueAt.getTime() ? "met" : "missed", dueAt, remainingMs: null };
  if (paused) return { status: "paused", dueAt, remainingMs: null };

  const remainingMs = dueAt.getTime() - now.getTime();
  if (remainingMs <= 0 || input.breached) return { status: "breached", dueAt, remainingMs };
  if (warnAt && now.getTime() >= warnAt.getTime()) return { status: "warning", dueAt, remainingMs };
  return { status: "running", dueAt, remainingMs };
}

/** The ticking clock that's due soonest, for the inbox column and the header chip. */
export function nextClock<T extends { kind: SlaTargetKind; state: ClockState }>(clocks: T[]): T | null {
  const ticking = clocks.filter((c) => ["running", "warning", "breached"].includes(c.state.status));
  if (ticking.length === 0) return null;
  return ticking.reduce((a, b) => ((a.state.dueAt?.getTime() ?? 0) <= (b.state.dueAt?.getTime() ?? 0) ? a : b));
}
