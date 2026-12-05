import { describe, expect, it } from "vitest";
import { summarizeDefinition } from "./summary";

describe("summarizeDefinition", () => {
  it("says what, how and when", () => {
    expect(summarizeDefinition({ metric: "tickets_created", chart: "number" })).toBe("Tickets created · number · last 30 days");
    expect(summarizeDefinition({ metric: "first_response_median", chart: "line", groupBy: "priority", over: "week", range: { preset: "90d" } })).toBe(
      "First response time (median) · line by priority, per week · last 90 days",
    );
  });

  it("uses custom field labels, custom dates and counts filters", () => {
    expect(
      summarizeDefinition(
        { metric: "tickets_resolved", chart: "bar", groupBy: "custom.device_type", range: { from: "2026-01-01", to: "2026-01-31" }, filters: { priority: ["high"], custom: { vip: "true" } } },
        { device_type: "Device type" },
      ),
    ).toBe("Tickets resolved · bars by device type · 2026-01-01 to 2026-01-31 · 2 filters");
  });

  it("leaves the range out of snapshots", () => {
    expect(summarizeDefinition({ metric: "tickets_open", chart: "bar", groupBy: "assignee" })).toBe("Open tickets (now) · bars by assignee");
  });
});
