import { describe, expect, it } from "vitest";
import { reconcile } from "./builder-rules";
import { ReportDefinition } from "./definition";

describe("reconcile", () => {
  const valid = (d: object) => ReportDefinition.safeParse(d).success;

  it("adjusts the other settings when the chart changes", () => {
    expect(reconcile({ metric: "tickets_created", chart: "bar" }, "chart")).toMatchObject({ groupBy: "category", over: "none" });
    expect(reconcile({ metric: "tickets_created", chart: "line" }, "chart")).toMatchObject({ over: "day" });
    expect(reconcile({ metric: "tickets_created", chart: "column", groupBy: "priority", over: "week" }, "chart")).toMatchObject({ groupBy: "none", over: "week" });
    expect(reconcile({ metric: "tickets_created", chart: "number", groupBy: "priority", over: "week" }, "chart")).toMatchObject({ groupBy: "none", over: "none" });
    expect(reconcile({ metric: "tickets_open", chart: "line" }, "chart")).toMatchObject({ chart: "number", over: "none" });
  });

  it("picks a chart that shows a new split", () => {
    expect(reconcile({ metric: "tickets_created", chart: "number", groupBy: "priority" }, "groupBy").chart).toBe("bar");
    expect(reconcile({ metric: "tickets_created", chart: "number", over: "week" }, "over").chart).toBe("column");
    expect(reconcile({ metric: "tickets_created", chart: "bar", groupBy: "priority", over: "week" }, "over").chart).toBe("line");
    expect(reconcile({ metric: "tickets_created", chart: "line", over: "none", groupBy: "none" }, "over").chart).toBe("number");
    expect(reconcile({ metric: "tickets_created", chart: "table", groupBy: "priority", over: "week" }, "over").chart).toBe("table");
    expect(reconcile({ metric: "tickets_open", chart: "line", over: "week", groupBy: "priority" }, "metric")).toMatchObject({ over: "none", chart: "bar" });
  });

  it("always ends with a valid definition", () => {
    const metrics = ["tickets_created", "tickets_open", "first_response_median"] as const;
    const charts = ["number", "bar", "line", "column", "table"] as const;
    const groups = ["none", "priority"];
    const overs = ["none", "day"] as const;
    for (const metric of metrics)
      for (const chart of charts)
        for (const groupBy of groups)
          for (const over of overs)
            for (const changed of ["metric", "chart", "groupBy", "over"] as const) {
              const out = reconcile({ metric, chart, groupBy, over }, changed);
              expect(valid(out), JSON.stringify({ metric, chart, groupBy, over, changed, out })).toBe(true);
            }
  });
});
