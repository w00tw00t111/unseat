// Pins the Reports numbers on the demo history to the results the queries
// gave before they were rewritten for speed (lib/services/__fixtures__,
// produced by the earlier code). A change to the queries must keep every
// number identical in UTC. The fixture is only regenerated on purpose, when
// a metric's definition changes.
//
// The clock is fixed so the seeded history is the same every run. It's set
// in the past, so the few SLA checks that compare with the database's now()
// see every due date as passed, today and on any later day.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { systemActor } from "@/lib/auth/actor";
import { setSetting } from "@/lib/settings";
import { createTempDatabase } from "@/test/temp-database";
import pinned from "./__fixtures__/reports-demo-utc.json";

const run = promisify(execFile);
const DAY = 86_400_000;
const NOW = Date.parse("2026-01-15T15:00:00Z");
const range = { from: new Date(NOW - 30 * DAY).toISOString(), to: new Date(NOW).toISOString() };
const actor = systemActor();

/** Built-in groups now show "High" rather than "high"; nothing else about them changed. */
const titled = <T extends { rows: { label: string }[] }>(b: T, groupBy: string) =>
  groupBy === "priority" || groupBy === "status" || groupBy === "channel"
    ? { ...b, rows: b.rows.map((r) => ({ ...r, label: r.label.charAt(0).toUpperCase() + r.label.slice(1) })) }
    : b;

describe("reports on the demo history", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let reports: typeof import("./reports");

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    reports = await import("./reports");
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    try {
      await (await import("./fields")).seedDemoFields(actor);
      expect(await (await import("./reports-demo")).seedDemoHistory(actor)).toEqual({ created: 72 });
    } finally {
      vi.useRealTimers();
    }
  });

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
  });

  it("matches the pinned headline numbers, daily volume, workload and AI cost", async () => {
    expect(await reports.overview(actor, range)).toMatchObject(pinned.overview);
    expect(await reports.volume(actor, range)).toEqual(pinned.volume);
    const workload = await reports.workload(actor, range);
    expect(workload.map((w) => ({ name: w.name, open: w.open, resolved: w.resolved }))).toEqual(pinned.workload);
    expect(await reports.aiCost(actor, range)).toEqual(pinned.aiCost);
  });

  it("matches the pinned breakdowns, built-in, custom and tag", async () => {
    for (const [key, groupBy] of [
      ["byCategory", "category"],
      ["byPriority", "priority"],
      ["byDevice", "custom.device_type"],
      ["byTag", "tag"],
    ] as const) {
      const result = await reports.breakdown(actor, { filters: range, groupBy });
      expect(result, groupBy).toMatchObject(titled(pinned[key], groupBy));
    }
  });

  it("matches the pinned numbers with built-in and custom filters", async () => {
    expect(await reports.overview(actor, { ...range, priority: ["high", "urgent"], custom: { device_type: "laptop" } })).toMatchObject(pinned.filtered);
  });

  it("counts days in the organisation's time zone, with the same totals", async () => {
    await setSetting("org", { name: "Acme Robotics", supportAddress: null, timezone: "Asia/Tokyo" });
    try {
      const tokyo = await reports.volume(actor, range);
      const sum = (v: { points: { created: number; resolved: number }[] }, k: "created" | "resolved") => v.points.reduce((s, p) => s + p[k], 0);
      // Same tickets, so the same totals...
      expect(sum(tokyo, "created")).toBe(sum(pinned.volume, "created"));
      expect(sum(tokyo, "resolved")).toBe(sum(pinned.volume, "resolved"));
      // ...but Tokyo is 9 hours ahead, so some tickets land on the next day.
      expect(tokyo.points.map((p) => p.created)).not.toEqual(pinned.volume.points.map((p) => p.created));
      // The headline numbers don't depend on where days start.
      expect(await reports.overview(actor, range)).toMatchObject(pinned.overview);
    } finally {
      await setSetting("org", { name: "Acme Robotics", supportAddress: null, timezone: "UTC" });
    }
  });
});
