import { describe, expect, it } from "vitest";
import { BUILDER_METRIC_LIST } from "./catalog";
import { ReportDefinition, pointCount, resolveRange } from "./definition";
import { METRICS } from "./metrics";

const NOW = Date.parse("2026-12-05T15:30:00Z");

describe("ReportDefinition", () => {
  it("fills in defaults", () => {
    expect(ReportDefinition.parse({ metric: "tickets_created" })).toEqual({
      v: 1,
      metric: "tickets_created",
      groupBy: "none",
      over: "none",
      chart: "table",
      range: { preset: "30d" },
      filters: {},
      limit: 10,
    });
  });

  it("accepts every sensible combination", () => {
    const ok = [
      { metric: "tickets_created", chart: "number" },
      { metric: "ai_resolved_rate", chart: "bar", groupBy: "category" },
      { metric: "first_response_median", chart: "line", over: "week", groupBy: "custom.device_type" },
      { metric: "tickets_resolved", chart: "column", over: "day" },
      { metric: "sla_breaches", chart: "table", over: "month", groupBy: "priority" },
      { metric: "tickets_open", chart: "bar", groupBy: "assignee" },
    ];
    for (const d of ok) expect(ReportDefinition.safeParse(d).success, JSON.stringify(d)).toBe(true);
  });

  it("rejects charts that can't show the data", () => {
    const issue = (d: object) => {
      const r = ReportDefinition.safeParse(d);
      return r.success ? null : r.error.issues[0].path[0];
    };
    expect(issue({ metric: "tickets_created", chart: "number", groupBy: "category" })).toBe("chart");
    expect(issue({ metric: "tickets_created", chart: "bar" })).toBe("groupBy");
    expect(issue({ metric: "tickets_created", chart: "bar", groupBy: "category", over: "day" })).toBe("chart");
    expect(issue({ metric: "tickets_created", chart: "line" })).toBe("over");
    expect(issue({ metric: "tickets_created", chart: "column", over: "day", groupBy: "category" })).toBe("chart");
    expect(issue({ metric: "tickets_open", chart: "line", over: "day" })).toBe("over");
    expect(issue({ metric: "nope" })).toBe("metric");
    expect(issue({ metric: "tickets_created", range: { from: "2026-02-01", to: "2026-01-01" } })).toBe("range");
    expect(issue({ metric: "tickets_created", limit: 100 })).toBe("limit");
  });

  it("points every builder metric at a documented definition", () => {
    for (const m of BUILDER_METRIC_LIST) expect(METRICS[m.definition], m.id).toBeDefined();
  });
});

describe("resolveRange", () => {
  it("resolves presets to whole days in the time zone", () => {
    expect(resolveRange({ preset: "today" }, "UTC", NOW)).toEqual({
      from: "2026-12-05T00:00:00.000Z",
      to: "2026-12-06T00:00:00.000Z",
      fromDay: "2026-12-05",
      toDay: "2026-12-05",
    });
    expect(resolveRange({ preset: "30d" }, "UTC", NOW)).toMatchObject({ fromDay: "2026-11-06", toDay: "2026-12-05" });
    expect(resolveRange({ preset: "this_month" }, "UTC", NOW)).toMatchObject({ fromDay: "2026-12-01", toDay: "2026-12-05" });
    expect(resolveRange({ preset: "last_month" }, "UTC", NOW)).toMatchObject({ fromDay: "2026-11-01", toDay: "2026-11-30" });
    expect(resolveRange({ preset: "today" }, "Pacific/Auckland", NOW)).toMatchObject({ fromDay: "2026-12-06", from: "2026-12-05T11:00:00.000Z" });
  });

  it("resolves custom dates and counts chart points", () => {
    expect(resolveRange({ from: "2026-01-01", to: "2026-01-31" }, "UTC", NOW)).toMatchObject({ from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" });
    expect(pointCount("2026-01-01", "2026-01-31", "day")).toBe(31);
    expect(pointCount("2026-01-01", "2026-12-31", "day")).toBe(365);
    expect(pointCount("2026-01-01", "2026-12-31", "week")).toBeLessThanOrEqual(54);
  });
});
