import { describe, expect, it } from "vitest";
import { coarseDuration, shortDuration, targetDuration } from "@/components/tickets/sla-format";
import { hoursSummary } from "@/components/sla/hours-summary";
import { ALWAYS_OPEN_HOURS, OFFICE_HOURS } from "./calendar";
import { slaState, type SlaColumns } from "./state";

const at = (iso: string) => new Date(iso);
const base: SlaColumns = {
  status: "open",
  slaPolicyId: "p1",
  firstResponseAt: null,
  firstResponseDueAt: at("2026-12-07T09:00:00Z"),
  firstResponseWarnAt: at("2026-12-07T08:45:00Z"),
  firstResponseBreached: false,
  resolvedAt: null,
  resolutionDueAt: at("2026-12-07T12:00:00Z"),
  resolutionWarnAt: at("2026-12-07T11:00:00Z"),
  resolutionBreached: false,
  slaPausedAt: null,
};

describe("slaState", () => {
  it("follows the clock due soonest: green, then amber, then red", () => {
    expect(slaState(base, at("2026-12-07T08:00:00Z"))).toMatchObject({ tone: "ok", next: { kind: "first_response", remainingMs: 3_600_000 } });
    expect(slaState(base, at("2026-12-07T08:50:00Z")).tone).toBe("warning");
    expect(slaState(base, at("2026-12-07T09:30:00Z"))).toMatchObject({ tone: "breached", next: { kind: "first_response" } });
  });

  it("moves to the resolution clock once first response is met", () => {
    const answered = { ...base, firstResponseAt: at("2026-12-07T08:30:00Z") };
    const s = slaState(answered, at("2026-12-07T10:00:00Z"));
    expect(s.firstResponse.status).toBe("met");
    expect(s).toMatchObject({ tone: "ok", next: { kind: "resolution" } });
  });

  it("shows paused while pending, and met or missed once resolved", () => {
    expect(slaState({ ...base, status: "pending", slaPausedAt: at("2026-12-07T08:10:00Z") }, at("2026-12-07T13:00:00Z"))).toMatchObject({
      tone: "paused",
      next: null,
    });
    const onTime = { ...base, status: "resolved", firstResponseAt: at("2026-12-07T08:30:00Z"), resolvedAt: at("2026-12-07T11:00:00Z") };
    expect(slaState(onTime, at("2026-12-08T00:00:00Z")).tone).toBe("met");
    const late = { ...onTime, resolvedAt: at("2026-12-07T13:00:00Z") };
    expect(slaState(late, at("2026-12-08T00:00:00Z"))).toMatchObject({ tone: "breached", resolution: { status: "missed" } });
  });

  it("stops the resolution clock on a ticket closed without resolving", () => {
    const closed = { ...base, status: "closed", firstResponseAt: at("2026-12-07T08:30:00Z") };
    expect(slaState(closed, at("2026-12-08T00:00:00Z"))).toMatchObject({ resolution: { status: "none" }, next: null, tone: "met" });
  });

  it("shows nothing for a ticket without SLA dates", () => {
    const none = { ...base, firstResponseDueAt: null, firstResponseWarnAt: null, resolutionDueAt: null, resolutionWarnAt: null };
    expect(slaState(none, at("2026-12-07T08:00:00Z"))).toMatchObject({ tone: "none", next: null });
  });
});

describe("SLA wording", () => {
  it("formats remaining time compactly, rounding up", () => {
    expect(shortDuration(30_000)).toBe("1m");
    expect(shortDuration(42 * 60_000)).toBe("42m");
    expect(shortDuration(-(3 * 60 + 5) * 60_000)).toBe("3h 5m");
    expect(shortDuration(2 * 3_600_000)).toBe("2h");
    expect(shortDuration((2 * 24 + 4) * 3_600_000)).toBe("2d 4h");
    expect(coarseDuration(-(18 * 60 + 10) * 60_000)).toBe("18h");
    expect(coarseDuration(12 * 60_000)).toBe("12m");
    expect(coarseDuration(50 * 3_600_000)).toBe("2d");
  });

  it("names targets in working days of the calendar", () => {
    expect(targetDuration(60)).toBe("1h");
    expect(targetDuration(540)).toBe("1 day");
    expect(targetDuration(1620)).toBe("3 days");
    expect(targetDuration(90)).toBe("1h 30m");
    expect(targetDuration(null)).toBe("no target");
    expect(targetDuration(1440, 1440)).toBe("1 day");
  });

  it("summarises opening hours", () => {
    expect(hoursSummary(OFFICE_HOURS)).toBe("Mon–Fri 08:00–17:00");
    expect(hoursSummary(ALWAYS_OPEN_HOURS)).toBe("24/7");
    expect(hoursSummary({ ...OFFICE_HOURS, fri: [{ start: "08:00", end: "14:00" }] })).toBe("Mon–Thu 08:00–17:00, Fri 08:00–14:00");
  });
});
