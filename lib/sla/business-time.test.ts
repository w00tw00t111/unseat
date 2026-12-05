import { describe, expect, it } from "vitest";
import { addBusinessMinutes, businessMinutesBetween, isOpenAt } from "./business-time";
import { ALWAYS_OPEN_HOURS, CalendarSchema, OFFICE_HOURS, isAlwaysOpen, parseCalendar, workingDayMinutes, type BusinessCalendar } from "./calendar";

// Mon-Fri 08:00-17:00 in New York. December is EST (UTC-5).
const newYork: BusinessCalendar = { timezone: "America/New_York", weeklyHours: OFFICE_HOURS, holidays: [] };
const london247: BusinessCalendar = { timezone: "Europe/London", weeklyHours: ALWAYS_OPEN_HOURS, holidays: [] };

const at = (iso: string) => new Date(iso);
const iso = (d: Date) => d.toISOString();

describe("addBusinessMinutes", () => {
  it("adds inside opening hours on the same day", () => {
    // Mon 2026-12-07 09:00 EST = 14:00Z
    expect(iso(addBusinessMinutes(at("2026-12-07T14:00:00Z"), 60, newYork))).toBe("2026-12-07T15:00:00.000Z");
  });

  it("starts counting at opening time when created before hours", () => {
    // Mon 06:00 local -> clock starts 08:00, +60 = 09:00 local (14:00Z)
    expect(iso(addBusinessMinutes(at("2026-12-07T11:00:00Z"), 60, newYork))).toBe("2026-12-07T14:00:00.000Z");
  });

  it("rolls to the next morning when created after hours", () => {
    // Mon 18:00 local -> Tue 09:00 local
    expect(iso(addBusinessMinutes(at("2026-12-07T23:00:00Z"), 60, newYork))).toBe("2026-12-08T14:00:00.000Z");
  });

  it("carries the remainder over the weekend", () => {
    // Fri 2026-12-11 16:30 local + 60 -> Mon 08:30 local
    expect(iso(addBusinessMinutes(at("2026-12-11T21:30:00Z"), 60, newYork))).toBe("2026-12-14T13:30:00.000Z");
  });

  it("treats a weekend start like Monday's opening", () => {
    // Sat noon local + 1 minute -> Mon 08:01 local
    expect(iso(addBusinessMinutes(at("2026-12-12T17:00:00Z"), 1, newYork))).toBe("2026-12-14T13:01:00.000Z");
  });

  it("ends exactly at closing time, not the next morning", () => {
    // Mon 16:00 + 60 -> Mon 17:00 local (22:00Z)
    expect(iso(addBusinessMinutes(at("2026-12-07T21:00:00Z"), 60, newYork))).toBe("2026-12-07T22:00:00.000Z");
  });

  it("skips holidays", () => {
    const withChristmas = { ...newYork, holidays: [{ date: "2026-12-25", name: "Christmas" }] };
    // Thu 2026-12-24 16:00 local + 120: 60 on Thu, Fri is a holiday, 60 on Mon -> Mon 09:00
    expect(iso(addBusinessMinutes(at("2026-12-24T21:00:00Z"), 120, withChristmas))).toBe("2026-12-28T14:00:00.000Z");
  });

  it("spans several business days", () => {
    // 3 days of 9 open hours from Mon 08:00 -> Wed 17:00
    expect(iso(addBusinessMinutes(at("2026-12-07T13:00:00Z"), 3 * 9 * 60, newYork))).toBe("2026-12-09T22:00:00.000Z");
  });

  it("keeps opening hours on local time across the spring-forward switch", () => {
    // New York moves to EDT (UTC-4) on Sun 2026-03-08.
    // Fri 2026-03-06 16:00 EST (21:00Z) + 120 -> Mon 2026-03-09 09:00 EDT (13:00Z)
    expect(iso(addBusinessMinutes(at("2026-03-06T21:00:00Z"), 120, newYork))).toBe("2026-03-09T13:00:00.000Z");
  });

  it("keeps opening hours on local time across the fall-back switch", () => {
    // New York returns to EST on Sun 2026-11-01.
    // Fri 2026-10-30 16:00 EDT (20:00Z) + 120 -> Mon 2026-11-02 09:00 EST (14:00Z)
    expect(iso(addBusinessMinutes(at("2026-10-30T20:00:00Z"), 120, newYork))).toBe("2026-11-02T14:00:00.000Z");
  });

  it("counts real elapsed time on a 24/7 calendar, even on a 25-hour day", () => {
    // London leaves BST on Sun 2026-10-25: that local day is 25 hours long.
    expect(iso(addBusinessMinutes(at("2026-10-24T22:00:00Z"), 180, london247))).toBe("2026-10-25T01:00:00.000Z");
    expect(iso(addBusinessMinutes(at("2026-10-24T12:00:00Z"), 48 * 60, london247))).toBe("2026-10-26T12:00:00.000Z");
  });

  it("counts real elapsed time on a 24/7 calendar across a 23-hour day", () => {
    // London enters BST on Sun 2026-03-29.
    expect(iso(addBusinessMinutes(at("2026-03-28T12:00:00Z"), 48 * 60, london247))).toBe("2026-03-30T12:00:00.000Z");
  });

  it("still skips holidays on a 24/7 calendar", () => {
    const cal = { ...london247, holidays: [{ date: "2026-12-25" }] };
    // Thu 2026-12-24 23:00 GMT + 120 -> 1 hour on Thursday, Christmas skipped, 01:00 on the 26th
    expect(iso(addBusinessMinutes(at("2026-12-24T23:00:00Z"), 120, cal))).toBe("2026-12-26T01:00:00.000Z");
  });

  it("handles half-hour time zones", () => {
    const kolkata: BusinessCalendar = { timezone: "Asia/Kolkata", weeklyHours: OFFICE_HOURS, holidays: [] };
    // Mon 2026-12-07 08:00 IST = 02:30Z; created at 01:00Z (06:30 IST) + 30 -> 08:30 IST = 03:00Z
    expect(iso(addBusinessMinutes(at("2026-12-07T01:00:00Z"), 30, kolkata))).toBe("2026-12-07T03:00:00.000Z");
  });

  it("supports split shifts and ignores overlapping ranges", () => {
    const split: BusinessCalendar = {
      timezone: "UTC",
      weeklyHours: {
        ...OFFICE_HOURS,
        mon: [
          { start: "13:00", end: "17:00" },
          { start: "08:00", end: "12:00" },
          { start: "09:00", end: "10:00" }, // inside the morning range, must not count twice
        ],
      },
      holidays: [],
    };
    // Mon 11:30 + 60 -> 30 before lunch, 30 after -> 13:30
    expect(iso(addBusinessMinutes(at("2026-12-07T11:30:00Z"), 60, split))).toBe("2026-12-07T13:30:00.000Z");
  });

  it("skips paused time", () => {
    // Mon 09:00 local + 120, paused 09:30-10:00 local -> 11:30 local (16:30Z)
    const pauses = [{ from: at("2026-12-07T14:30:00Z"), to: at("2026-12-07T15:00:00Z") }];
    expect(iso(addBusinessMinutes(at("2026-12-07T14:00:00Z"), 120, newYork, pauses))).toBe("2026-12-07T16:30:00.000Z");
  });

  it("doesn't double-count a pause that covers closed hours", () => {
    // Paused Fri 16:00 local to Mon 09:00 local: only 2 open hours are lost.
    const pauses = [{ from: at("2026-12-11T21:00:00Z"), to: at("2026-12-14T14:00:00Z") }];
    // Fri 15:00 local + 120 -> 60 before the pause, then Mon 09:00 + 60 = 10:00 local
    expect(iso(addBusinessMinutes(at("2026-12-11T20:00:00Z"), 120, newYork, pauses))).toBe("2026-12-14T15:00:00.000Z");
  });

  it("returns the start for zero or negative minutes", () => {
    expect(iso(addBusinessMinutes(at("2026-12-12T17:00:00Z"), 0, newYork))).toBe("2026-12-12T17:00:00.000Z");
    expect(iso(addBusinessMinutes(at("2026-12-12T17:00:00Z"), -5, newYork))).toBe("2026-12-12T17:00:00.000Z");
  });

  it("refuses a calendar that never opens instead of looping", () => {
    const closed = { timezone: "UTC", weeklyHours: { ...OFFICE_HOURS, mon: [], tue: [], wed: [], thu: [], fri: [] }, holidays: [] };
    expect(() => addBusinessMinutes(at("2026-12-07T09:00:00Z"), 60, closed)).toThrow(/no open hours/);
  });

  it("refuses an open-ended pause", () => {
    expect(() =>
      addBusinessMinutes(at("2026-12-07T14:00:00Z"), 60, newYork, [{ from: at("2026-12-07T14:30:00Z"), to: new Date(NaN) }]),
    ).toThrow(TypeError);
  });
});

describe("businessMinutesBetween", () => {
  it("counts only opening hours", () => {
    // Fri 16:00 local -> Mon 10:00 local = 60 + 120
    expect(businessMinutesBetween(at("2026-12-11T21:00:00Z"), at("2026-12-14T15:00:00Z"), newYork)).toBe(180);
  });

  it("is zero outside hours and for reversed ranges", () => {
    expect(businessMinutesBetween(at("2026-12-12T10:00:00Z"), at("2026-12-13T22:00:00Z"), newYork)).toBe(0);
    expect(businessMinutesBetween(at("2026-12-14T15:00:00Z"), at("2026-12-11T21:00:00Z"), newYork)).toBe(0);
  });

  it("matches wall-clock time on a 24/7 calendar across DST", () => {
    expect(businessMinutesBetween(at("2026-03-28T12:00:00Z"), at("2026-03-30T12:00:00Z"), london247)).toBe(48 * 60);
    expect(businessMinutesBetween(at("2026-10-24T12:00:00Z"), at("2026-10-26T12:00:00Z"), london247)).toBe(48 * 60);
  });

  it("subtracts paused time, including a pause that is still running up to now", () => {
    const pauses = [{ from: at("2026-12-07T15:00:00Z"), to: at("2026-12-07T16:00:00Z") }];
    // Mon 09:00 -> 12:00 local is 180 open minutes, 60 of them paused
    expect(businessMinutesBetween(at("2026-12-07T14:00:00Z"), at("2026-12-07T17:00:00Z"), newYork, pauses)).toBe(120);
  });

  it("returns fractional minutes", () => {
    expect(businessMinutesBetween(at("2026-12-07T14:00:00Z"), at("2026-12-07T14:00:30Z"), newYork)).toBe(0.5);
  });

  it("round-trips with addBusinessMinutes from awkward starts", () => {
    const calendars = [newYork, london247, { ...newYork, holidays: [{ date: "2026-12-25" }, { date: "2027-01-01" }] }];
    const starts = [
      "2026-12-07T14:00:00Z", // open
      "2026-12-12T17:00:00Z", // weekend
      "2026-12-24T21:59:00Z", // just before closing, holiday next
      "2026-03-06T21:00:00Z", // DST weekend next
      "2026-10-24T23:30:00Z", // London fall-back night
    ];
    for (const calendar of calendars) {
      for (const s of starts) {
        for (const minutes of [1, 59, 60, 240, 480, 1440, 2400]) {
          const start = at(s);
          const due = addBusinessMinutes(start, minutes, calendar);
          // The due date is the first instant when `minutes` have passed.
          expect(businessMinutesBetween(start, due, calendar)).toBe(minutes);
        }
      }
    }
  });
});

describe("isOpenAt", () => {
  it("knows opening hours, closing time, weekends and holidays", () => {
    const cal = { ...newYork, holidays: [{ date: "2026-12-25" }] };
    expect(isOpenAt(at("2026-12-07T14:00:00Z"), cal)).toBe(true); // Mon 09:00
    expect(isOpenAt(at("2026-12-07T22:00:00Z"), cal)).toBe(false); // Mon 17:00, closing is exclusive
    expect(isOpenAt(at("2026-12-12T17:00:00Z"), cal)).toBe(false); // Saturday
    expect(isOpenAt(at("2026-12-25T15:00:00Z"), cal)).toBe(false); // holiday
    expect(isOpenAt(at("2026-12-12T03:00:00Z"), london247)).toBe(true);
  });
});

describe("CalendarSchema", () => {
  const valid = { timezone: "Europe/Berlin", weeklyHours: OFFICE_HOURS, holidays: [] };

  it("accepts office hours and 24/7", () => {
    expect(CalendarSchema.safeParse(valid).success).toBe(true);
    const always = CalendarSchema.parse({ ...valid, weeklyHours: ALWAYS_OPEN_HOURS });
    expect(isAlwaysOpen(always.weeklyHours)).toBe(true);
    expect(isAlwaysOpen(OFFICE_HOURS)).toBe(false);
  });

  it("rejects unknown zones, backwards ranges, bad times and closed calendars", () => {
    expect(CalendarSchema.safeParse({ ...valid, timezone: "Mars/Olympus" }).success).toBe(false);
    expect(
      CalendarSchema.safeParse({ ...valid, weeklyHours: { ...OFFICE_HOURS, mon: [{ start: "17:00", end: "08:00" }] } }).success,
    ).toBe(false);
    expect(
      CalendarSchema.safeParse({ ...valid, weeklyHours: { ...OFFICE_HOURS, mon: [{ start: "8:00", end: "17:00" }] } }).success,
    ).toBe(false);
    const closed = { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] };
    expect(CalendarSchema.safeParse({ ...valid, weeklyHours: closed }).success).toBe(false);
    expect(CalendarSchema.safeParse({ ...valid, holidays: [{ date: "25/12/2026" }] }).success).toBe(false);
  });

  it("measures a working day as the most common daily length", () => {
    expect(workingDayMinutes(OFFICE_HOURS)).toBe(540);
    expect(workingDayMinutes(ALWAYS_OPEN_HOURS)).toBe(1440);
    // Short Friday: four 9-hour days beat one 6-hour day
    expect(workingDayMinutes({ ...OFFICE_HOURS, fri: [{ start: "08:00", end: "14:00" }] })).toBe(540);
  });

  it("fills missing weekdays with closed", () => {
    const parsed = CalendarSchema.parse({ timezone: "UTC", weeklyHours: { mon: [{ start: "09:00", end: "17:00" }] } });
    expect(parsed.weeklyHours.sun).toEqual([]);
    expect(parsed.holidays).toEqual([]);
  });

  it("falls back to office hours for a broken row instead of failing", () => {
    expect(parseCalendar({ timezone: "Nowhere/Land", weeklyHours: "nonsense", holidays: null })).toEqual({
      timezone: "UTC",
      weeklyHours: OFFICE_HOURS,
      holidays: [],
    });
  });
});
