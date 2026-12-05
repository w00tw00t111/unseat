import { describe, expect, it } from "vitest";
import { buildFieldCatalog, type TicketFacts } from "@/lib/workflows/conditions";
import { OFFICE_HOURS } from "./calendar";
import { WARNING_SHARE, computeDueDates, nextClock, slaClockState } from "./clock";
import {
  DEFAULT_ESCALATIONS,
  DEFAULT_TARGETS,
  defaultTargets,
  matchPolicy,
  orderPolicies,
  parsePolicy,
  policyFields,
  raisedPriority,
  type SlaPolicyRule,
} from "./policy";

const catalog = buildFieldCatalog([{ key: "plan", label: "Plan", type: "dropdown", options: [{ value: "enterprise", label: "Enterprise" }] }]);
const facts = (values: Record<string, unknown>): TicketFacts => ({ values, catalog });

function policy(overrides: Partial<SlaPolicyRule> & Pick<SlaPolicyRule, "id">): SlaPolicyRule {
  return {
    name: overrides.id,
    position: 0,
    enabled: true,
    isDefault: false,
    conditions: { all: [] },
    targets: DEFAULT_TARGETS,
    calendarId: null,
    escalations: DEFAULT_ESCALATIONS,
    ...overrides,
  };
}

const fallback = policy({ id: "default", isDefault: true, position: 0 });
const enterprise = policy({
  id: "enterprise",
  position: 1,
  conditions: { all: [{ field: "custom.plan", op: "eq", value: "enterprise" }] },
});
const network = policy({
  id: "network",
  position: 2,
  conditions: { all: [{ field: "category", op: "eq", value: "Network" }] },
});

describe("matchPolicy", () => {
  it("picks the first matching policy by position", () => {
    const t = facts({ category: "Network", "custom.plan": "enterprise", priority: "high" });
    expect(matchPolicy([network, fallback, enterprise], t)?.id).toBe("enterprise");
    expect(matchPolicy([fallback, { ...network, position: 0 }, enterprise], t)?.id).toBe("network");
  });

  it("falls back to the default, even when the default sorts first by position", () => {
    expect(matchPolicy([fallback, enterprise, network], facts({ category: "Access" }))?.id).toBe("default");
  });

  it("skips disabled policies", () => {
    const t = facts({ "custom.plan": "enterprise" });
    expect(matchPolicy([fallback, { ...enterprise, enabled: false }], t)?.id).toBe("default");
  });

  it("returns null only when there is no default", () => {
    expect(matchPolicy([enterprise], facts({}))).toBeNull();
  });

  it("orders the default last whatever its position", () => {
    expect(orderPolicies([fallback, network, enterprise]).map((p) => p.id)).toEqual(["enterprise", "network", "default"]);
  });
});

describe("parsePolicy", () => {
  const row = {
    id: "p1",
    name: "VIP",
    position: 1,
    enabled: true,
    isDefault: false,
    conditions: {},
    targets: DEFAULT_TARGETS,
    calendarId: null,
    escalations: {},
  };

  it("reads {} conditions as match-all and fills escalation defaults", () => {
    const p = parsePolicy(row);
    expect(p.conditions).toEqual({ all: [] });
    expect(p.escalations).toEqual(DEFAULT_ESCALATIONS);
    expect(p.enabled).toBe(true);
  });

  it("switches off a custom policy whose conditions are broken, never matching by accident", () => {
    const p = parsePolicy({ ...row, conditions: { all: [{ field: "category", op: "explodes", value: 1 }] } });
    expect(p.enabled).toBe(false);
    expect(matchPolicy([p, fallback], facts({}))?.id).toBe("default");
  });

  it("keeps the default usable even with broken JSON", () => {
    const p = parsePolicy({ ...row, isDefault: true, enabled: false, conditions: "nope", targets: { urgent: 5 } });
    expect(p.enabled).toBe(true);
    expect(p.targets).toEqual(DEFAULT_TARGETS);
  });
});

describe("policy helpers", () => {
  it("knows which fields can switch a ticket's policy", () => {
    expect([...policyFields([fallback, enterprise, network, { ...network, id: "off", enabled: false }])].sort()).toEqual([
      "category",
      "custom.plan",
      "priority",
    ]);
  });

  it("raises priority one step, never past urgent", () => {
    expect(raisedPriority("normal")).toBe("high");
    expect(raisedPriority("urgent")).toBe("urgent");
  });

  it("seeds the spec's targets in business minutes", () => {
    expect(DEFAULT_TARGETS.urgent).toEqual({ firstResponseMinutes: 60, resolutionMinutes: 240 });
    expect(DEFAULT_TARGETS.high).toEqual({ firstResponseMinutes: 240, resolutionMinutes: 540 });
    expect(DEFAULT_TARGETS.normal).toEqual({ firstResponseMinutes: 540, resolutionMinutes: 1620 });
    expect(DEFAULT_TARGETS.low).toEqual({ firstResponseMinutes: 540, resolutionMinutes: 2700 });
    expect(defaultTargets(1440).low.resolutionMinutes).toBe(7200);
  });
});

describe("clocks", () => {
  const utcOffice = { timezone: "UTC", weeklyHours: OFFICE_HOURS, holidays: [] };
  const start = new Date("2026-12-07T08:00:00Z"); // Monday opening

  it("warns at 75 percent of the target in business time", () => {
    const { dueAt, warnAt } = computeDueDates(start, 60, utcOffice);
    expect(WARNING_SHARE).toBe(0.75);
    expect(dueAt.toISOString()).toBe("2026-12-07T09:00:00.000Z");
    expect(warnAt.toISOString()).toBe("2026-12-07T08:45:00.000Z");
  });

  it("puts the warning before a weekend when the target spans it", () => {
    // Fri 16:00 + 240: due Mon 11:00; 75% (180) lands Mon 10:00
    const { dueAt, warnAt } = computeDueDates(new Date("2026-12-11T16:00:00Z"), 240, utcOffice);
    expect(dueAt.toISOString()).toBe("2026-12-14T11:00:00.000Z");
    expect(warnAt.toISOString()).toBe("2026-12-14T10:00:00.000Z");
  });

  const dueAt = new Date("2026-12-07T09:00:00Z");
  const warnAt = new Date("2026-12-07T08:45:00Z");
  const base = { dueAt, warnAt, metAt: null, paused: false };
  const at = (iso: string) => new Date(iso);

  it("moves from running to warning to breached as time passes", () => {
    expect(slaClockState(base, at("2026-12-07T08:30:00Z"))).toMatchObject({ status: "running", remainingMs: 30 * 60_000 });
    expect(slaClockState(base, at("2026-12-07T08:45:00Z")).status).toBe("warning");
    expect(slaClockState(base, at("2026-12-07T09:00:00Z")).status).toBe("breached");
    expect(slaClockState(base, at("2026-12-07T10:00:00Z")).remainingMs).toBe(-60 * 60_000);
  });

  it("reports met or missed once the clock stops", () => {
    expect(slaClockState({ ...base, metAt: at("2026-12-07T08:59:00Z") }, at("2026-12-08T00:00:00Z")).status).toBe("met");
    expect(slaClockState({ ...base, metAt: at("2026-12-07T09:01:00Z") }, at("2026-12-08T00:00:00Z")).status).toBe("missed");
  });

  it("shows paused and none without a countdown", () => {
    expect(slaClockState({ ...base, paused: true }, at("2026-12-07T10:00:00Z"))).toMatchObject({ status: "paused", remainingMs: null });
    expect(slaClockState({ ...base, dueAt: null }, at("2026-12-07T10:00:00Z")).status).toBe("none");
  });

  it("keeps a breach the sweep recorded even if the due date later moved", () => {
    expect(slaClockState({ ...base, breached: true }, at("2026-12-07T08:00:00Z")).status).toBe("breached");
  });

  it("picks the ticking clock due soonest", () => {
    const now = at("2026-12-07T08:00:00Z");
    const first = { kind: "first_response" as const, state: slaClockState(base, now) };
    const resolution = { kind: "resolution" as const, state: slaClockState({ ...base, dueAt: at("2026-12-07T12:00:00Z") }, now) };
    const met = { kind: "first_response" as const, state: slaClockState({ ...base, metAt: now }, now) };
    expect(nextClock([resolution, first])?.kind).toBe("first_response");
    expect(nextClock([met, resolution])?.kind).toBe("resolution");
    expect(nextClock([met])).toBeNull();
  });
});
