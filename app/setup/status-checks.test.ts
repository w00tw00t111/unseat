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
  clientIp: "shared",
};

describe("toStatusChecks", () => {
  it("lists all eight checks in a stable order", () => {
    expect(toStatusChecks(nothing).map((c) => c.id)).toEqual([
      "database",
      "email",
      "inbound",
      "blob",
      "ai",
      "cron",
      "app-secret",
      "client-ip",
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
      clientIp: "vercel",
    };
    expect(toStatusChecks(all).every((c) => c.state === "ready")).toBe(true);
  });

  it("warns when sign-in limits are shared, and names the fix", () => {
    const row = toStatusChecks(nothing).find((c) => c.id === "client-ip")!;
    expect(row.state).toBe("missing");
    expect(row.hint).toContain("Rate limits are shared: set TRUSTED_PROXIES");
    for (const clientIp of ["vercel", "header", "proxies"] as const) {
      expect(toStatusChecks({ ...nothing, clientIp }).find((c) => c.id === "client-ip")!.state).toBe("ready");
    }
  });

  it("shows the reporting views row only when it was checked, with the owner fix", () => {
    expect(toStatusChecks(nothing).some((c) => c.id === "reporting-views")).toBe(false);
    const ready = toStatusChecks({ ...nothing, reportingViews: { state: "ready", rebuilt: false } }).at(-1)!;
    expect(ready).toMatchObject({ id: "reporting-views", state: "ready" });

    const fixSql = 'alter view reporting.ticket_custom owner to "unseat";';
    const wrong = toStatusChecks({
      ...nothing,
      reportingViews: { state: "owner_mismatch", owner: "postgres", appRole: "unseat", fixSql },
    }).at(-1)!;
    expect(wrong.state).toBe("missing");
    expect(wrong.hint).toContain("Reporting views are owned by a different role (postgres)");
    expect(wrong.code).toBe(fixSql);
  });
});
