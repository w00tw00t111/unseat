import { describe, expect, it } from "vitest";
import { OFFICE_HOURS, type BusinessCalendar } from "@/lib/sla/calendar";
import {
  confidentialHold,
  hashLinkSecret,
  linkExpiresAt,
  linkSecret,
  localDateOf,
  looksLikeLinkSecret,
  noticeWindowOpen,
  sameHash,
} from "./task-links";

const calendar: BusinessCalendar = {
  timezone: "Europe/London",
  weeklyHours: OFFICE_HOURS,
  holidays: [{ date: "2027-01-08", name: "Office closed" }],
};

describe("link secrets", () => {
  it("are fixed per row and app secret, and only their hash is kept", () => {
    const a = linkSecret("2b1f8c7e-0000-4000-8000-000000000001", "app-secret-one");
    expect(a).toBe(linkSecret("2b1f8c7e-0000-4000-8000-000000000001", "app-secret-one"));
    expect(a).not.toBe(linkSecret("2b1f8c7e-0000-4000-8000-000000000002", "app-secret-one"));
    // A new APP_SECRET makes every old link stop working.
    expect(a).not.toBe(linkSecret("2b1f8c7e-0000-4000-8000-000000000001", "app-secret-two"));
    expect(looksLikeLinkSecret(a)).toBe(true);
    expect(hashLinkSecret(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashLinkSecret(a)).not.toContain(a);
  });

  it("refuses anything that isn't shaped like a secret", () => {
    for (const bad of ["", "short", "x".repeat(44), "a".repeat(42) + "!", "../../etc/passwd"]) expect(looksLikeLinkSecret(bad)).toBe(false);
  });

  it("compares hashes exactly", () => {
    const h = hashLinkSecret("one");
    expect(sameHash(h, hashLinkSecret("one"))).toBe(true);
    expect(sameHash(h, hashLinkSecret("two"))).toBe(false);
    expect(sameHash(h, "abcd")).toBe(false);
  });

  it("expire 30 days after they're sent", () => {
    expect(linkExpiresAt(new Date("2027-01-01T09:00:00Z")).toISOString()).toBe("2027-01-31T09:00:00.000Z");
  });
});

describe("notice window", () => {
  // Due Friday 15 January 2027, 17:00 London. Five business days before is
  // Friday 8th, a holiday, so the window opens Thursday 7th (8th doesn't count).
  const due = new Date("2027-01-15T17:00:00Z");

  it("opens five business days before the due day, skipping weekends and holidays", () => {
    expect(noticeWindowOpen(new Date("2027-01-06T23:00:00Z"), due, calendar)).toBe(false);
    expect(noticeWindowOpen(new Date("2027-01-07T00:00:00Z"), due, calendar)).toBe(true);
    expect(noticeWindowOpen(new Date("2027-01-14T12:00:00Z"), due, calendar)).toBe(true);
  });

  it("is open at once for a task with no due date, or one already late", () => {
    expect(noticeWindowOpen(new Date("2027-01-01T00:00:00Z"), null, calendar)).toBe(true);
    expect(noticeWindowOpen(new Date("2027-02-01T00:00:00Z"), due, calendar)).toBe(true);
  });

  it("reads days in the calendar's zone", () => {
    expect(localDateOf(new Date("2027-01-07T23:30:00Z"), "Europe/London")).toBe("2027-01-07");
    expect(localDateOf(new Date("2027-01-07T23:30:00Z"), "Asia/Tokyo")).toBe("2027-01-08");
  });
});

describe("confidential hold", () => {
  const cutoffAt = new Date("2027-01-15T17:00:00Z");
  it("holds links for a confidential runbook until its cut-off", () => {
    expect(confidentialHold(new Date("2027-01-15T16:59:59Z"), { confidential: true, cutoffAt })).toBe(true);
    expect(confidentialHold(new Date("2027-01-15T17:00:00Z"), { confidential: true, cutoffAt })).toBe(false);
  });
  it("never holds a runbook that isn't confidential, or one with no cut-off", () => {
    expect(confidentialHold(new Date("2027-01-01T00:00:00Z"), { confidential: false, cutoffAt })).toBe(false);
    expect(confidentialHold(new Date("2027-01-01T00:00:00Z"), { confidential: true, cutoffAt: null })).toBe(false);
  });
});
