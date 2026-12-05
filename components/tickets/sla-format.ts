// Words and durations for SLA display, shared by the chip, the inbox column
// and the timeline.

import type { SlaTargetKind } from "@/lib/sla/clock";

export const TARGET_LABEL: Record<SlaTargetKind, string> = {
  first_response: "First response",
  resolution: "Resolution",
};

/** "42m", "3h 5m", "2d 4h". Rounds up minutes so "due in 0m" never shows while time remains. */
export function shortDuration(ms: number): string {
  const minutes = Math.max(1, Math.ceil(Math.abs(ms) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

/** Just the largest unit, for tight spaces: "42m", "18h", "3d". */
export function coarseDuration(ms: number): string {
  const minutes = Math.max(1, Math.ceil(Math.abs(ms) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** Business minutes as people say them, using the calendar's day length: "4h", "1 day", "3 days". */
export function targetDuration(minutes: number | null, dayMinutes = 540): string {
  if (!minutes) return "no target";
  if (minutes >= dayMinutes && minutes % dayMinutes === 0) {
    const days = minutes / dayMinutes;
    return `${days} ${days === 1 ? "day" : "days"}`;
  }
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return minutes > 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
}
