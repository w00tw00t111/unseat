import { describe, expect, it } from "vitest";
import { OFFICE_HOURS, type BusinessCalendar } from "@/lib/sla/calendar";
import { addBusinessDays, atLocalTime, closeOfDay, isBusinessDay, shiftDate, taskDueAt } from "./business-days";

// Mon-Fri 08:00-17:00 in New York, with Christmas and New Year's Day off.
// 2026-12-07 is a Monday. December and January are EST (UTC-5).
const newYork: BusinessCalendar = {
  timezone: "America/New_York",
  weeklyHours: OFFICE_HOURS,
  holidays: [{ date: "2026-12-25" }, { date: "2027-01-01" }],
};

describe("addBusinessDays", () => {
  it("skips weekends both ways", () => {
    expect(addBusinessDays("2026-12-11", 1, newYork)).toBe("2026-12-14"); // Fri + 1 = Mon
    expect(addBusinessDays("2026-12-14", -1, newYork)).toBe("2026-12-11"); // Mon - 1 = Fri
    expect(addBusinessDays("2026-12-14", -10, newYork)).toBe("2026-11-30");
    expect(addBusinessDays("2026-12-07", 4, newYork)).toBe("2026-12-11");
  });

  it("skips holidays", () => {
    // Thu 24 Dec + 1: Christmas (Fri) and the weekend don't count.
    expect(addBusinessDays("2026-12-24", 1, newYork)).toBe("2026-12-28");
    // Mon 4 Jan - 3: Fri 1 Jan is a holiday, so Tue 29 Dec.
    expect(addBusinessDays("2027-01-04", -3, newYork)).toBe("2026-12-29");
  });

  it("keeps offset 0 on the anchor, or rolls a closed anchor forward", () => {
    expect(addBusinessDays("2026-12-09", 0, newYork)).toBe("2026-12-09");
    expect(addBusinessDays("2026-12-12", 0, newYork)).toBe("2026-12-14"); // Saturday -> Monday
    expect(addBusinessDays("2026-12-25", 0, newYork)).toBe("2026-12-28"); // Christmas -> Monday
  });

  it("counts the seeded 22 business days for 'delete after 30 days'", () => {
    // Last day Fri 4 Dec 2026; 22 business days on, skipping Christmas and New Year's Day.
    expect(addBusinessDays("2026-12-04", 22, newYork)).toBe("2027-01-07");
  });

  it("refuses a calendar with no open days instead of looping", () => {
    const closed: BusinessCalendar = { ...newYork, weeklyHours: { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] } };
    expect(() => addBusinessDays("2026-12-07", 1, closed)).toThrow("no open days");
  });
});

describe("times of day", () => {
  it("knows business days and shifts calendar dates across months", () => {
    expect(isBusinessDay("2026-12-07", newYork)).toBe(true);
    expect(isBusinessDay("2026-12-12", newYork)).toBe(false);
    expect(isBusinessDay("2026-12-25", newYork)).toBe(false);
    expect(shiftDate("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("puts a time of day in the calendar's zone, daylight saving included", () => {
    expect(atLocalTime("2026-12-07", "17:00:00", newYork).toISOString()).toBe("2026-12-07T22:00:00.000Z");
    // 16 Mar 2027 is after the spring switch (14 Mar): EDT, UTC-4.
    expect(atLocalTime("2027-03-16", "17:00", newYork).toISOString()).toBe("2027-03-16T21:00:00.000Z");
  });

  it("closes the day at the end of its last open range", () => {
    expect(closeOfDay("2026-12-07", newYork).toISOString()).toBe("2026-12-07T22:00:00.000Z");
    const split: BusinessCalendar = {
      ...newYork,
      weeklyHours: { ...OFFICE_HOURS, mon: [{ start: "08:00", end: "12:00" }, { start: "13:00", end: "18:30" }] },
    };
    expect(closeOfDay("2026-12-07", split).toISOString()).toBe("2026-12-07T23:30:00.000Z");
  });
});

describe("taskDueAt", () => {
  const cutoffAt = new Date("2026-12-11T20:00:00Z"); // Fri 15:00 local
  const base = { anchorDate: "2026-12-11", cutoffAt };

  it("is due at close of business without a time", () => {
    expect(taskDueAt({ ...base, kind: "onboarding", offsetDays: -3, dueTime: null }, newYork)).toEqual({
      dueDate: "2026-12-08",
      dueAt: new Date("2026-12-08T22:00:00Z"),
    });
  });

  it("uses the template's time of day when it has one", () => {
    expect(taskDueAt({ ...base, kind: "offboarding", offsetDays: 0, dueTime: "12:00" }, newYork).dueAt).toEqual(
      new Date("2026-12-11T17:00:00Z"),
    );
  });

  it("is due at the cut-off for an offboarding task on the last day with no time", () => {
    expect(taskDueAt({ ...base, kind: "offboarding", offsetDays: 0, dueTime: null }, newYork).dueAt).toEqual(cutoffAt);
    // Only offset 0: the next day's tasks close at end of business as usual.
    expect(taskDueAt({ ...base, kind: "offboarding", offsetDays: 1, dueTime: null }, newYork).dueAt).toEqual(
      new Date("2026-12-14T22:00:00Z"),
    );
    // Onboarding has no cut-off rule.
    expect(taskDueAt({ ...base, kind: "onboarding", offsetDays: 0, dueTime: null }, newYork).dueAt).toEqual(
      new Date("2026-12-11T22:00:00Z"),
    );
  });
});
