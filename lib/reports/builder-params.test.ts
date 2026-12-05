import { describe, expect, it } from "vitest";
import { DEFAULT_DEFINITION, builderQuery, parseBuilderParams } from "./builder-params";

describe("builder URL", () => {
  it("starts from the default report", () => {
    expect(parseBuilderParams({})).toMatchObject({ ...DEFAULT_DEFINITION, groupBy: "none", over: "none", filters: {} });
  });

  it("round-trips a full definition, filters included", () => {
    const def = parseBuilderParams({
      metric: "first_response_median",
      groupBy: "custom.device_type",
      over: "week",
      chart: "line",
      from: "2026-10-01",
      to: "2026-11-30",
      limit: "4",
      priority: ["high", "urgent"],
      "cf.affected_apps": ["teams", "vpn"],
    });
    expect(def).toEqual({
      metric: "first_response_median",
      groupBy: "custom.device_type",
      over: "week",
      chart: "line",
      range: { from: "2026-10-01", to: "2026-11-30" },
      limit: 4,
      filters: { priority: ["high", "urgent"], custom: { affected_apps: ["teams", "vpn"] } },
    });
    const again = parseBuilderParams(Object.fromEntries([...new URLSearchParams(builderQuery(def))].reduce((m, [k, v]) => {
      const prev = m.get(k);
      m.set(k, prev === undefined ? v : ([] as string[]).concat(prev, v));
      return m;
    }, new Map<string, string | string[]>())));
    expect(again).toEqual(def);
  });

  it("ignores values it doesn't know", () => {
    expect(parseBuilderParams({ metric: "nope", chart: "pie", over: "hourly", range: "forever" })).toMatchObject({
      metric: "tickets_created",
      chart: "number",
      over: "none",
      range: { preset: "30d" },
    });
  });
});
