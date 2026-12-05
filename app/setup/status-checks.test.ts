import { describe, expect, it } from "vitest";
import type { SystemStatus } from "@/lib/services/system";
import { toStatusChecks } from "./status-checks";

const nothing: SystemStatus = {
  database: "not_configured",
  adminExists: false,
  email: false,
  inboundWebhook: false,
  blob: false,
  cronSecret: false,
  appSecret: false,
};

describe("toStatusChecks", () => {
  it("lists all six integrations in a stable order", () => {
    expect(toStatusChecks(nothing).map((c) => c.id)).toEqual([
      "database",
      "email",
      "inbound",
      "blob",
      "cron",
      "app-secret",
    ]);
  });

  it("marks a missing database as blocking and everything else as missing", () => {
    const checks = toStatusChecks(nothing);
    expect(checks[0].state).toBe("blocking");
    expect(checks.slice(1).every((c) => c.state === "missing")).toBe(true);
  });

  it("explains each database problem differently", () => {
    const hints = (["not_configured", "unreachable", "not_migrated", "ready"] as const).map(
      (database) => toStatusChecks({ ...nothing, database })[0].hint,
    );
    expect(new Set(hints).size).toBe(4);
  });

  it("shows everything ready on a fully configured install", () => {
    const all: SystemStatus = {
      database: "ready",
      adminExists: false,
      email: true,
      inboundWebhook: true,
      blob: true,
      cronSecret: true,
      appSecret: true,
    };
    expect(toStatusChecks(all).every((c) => c.state === "ready")).toBe(true);
  });
});
