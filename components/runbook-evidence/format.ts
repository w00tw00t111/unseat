// Date and label helpers for the evidence report. Every time carries its
// year and the report names its time zone once, because a printed copy may
// be read in an audit months later, far from the helpdesk.

import type { EvidenceActorDto, EvidenceTaskDto } from "@/lib/services/runbook-evidence";

/** "Mon 28 Dec 2026, 17:00" in the given zone. */
export function stamp(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone });
}

/** "Mon 11 Jan 2027" for a calendar date (no time zone involved). */
export function calendarDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export const OUTCOME_LABEL: Record<EvidenceTaskDto["outcome"], string> = {
  open: "Open",
  done: "Done",
  approved: "Approved",
  rejected: "Rejected",
  closed: "Closed, not done",
};

/** "Manager (Priya Shah) · priya@acme.example": stakeholders have no account, so their address is the record. */
export function actorText(actor: EvidenceActorDto): string {
  return actor.email ? `${actor.label} · ${actor.email}` : actor.label;
}
