import { describe, expect, it } from "vitest";
import type { SystemStatus } from "@/lib/services/system";
import { toStatusChecks } from "./status-checks";

const nothing: SystemStatus = {
  database: "not_configured",
  adminExists: false,
  email: false,
  emailDriver: "none",
  inboundWebhook: false,
  blob: false,
  cronSecret: false,
  appSecret: false,
  ai: false,
  setupTokenRequired: false,
};

describe("toStatusChecks", () => {
  it("lists all seven integrations in a stable order", () => {
    expect(toStatusChecks(nothing).map((c) => c.id)).toEqual([
      "database",
      "email",
      "inbound",
      "blob",
      "ai",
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
      emailDriver: "resend",
      inboundWebhook: true,
      blob: true,
      cronSecret: true,
      appSecret: true,
      ai: true,
      setupTokenRequired: false,
    };
    expect(toStatusChecks(all).every((c) => c.state === "ready")).toBe(true);
  });
});
