import { describe, expect, it } from "vitest";
import type { Conditions } from "@/lib/workflows/conditions";
import {
  canonical,
  decodeFilters,
  encodeFilters,
  extraCount,
  fromLegacyParams,
  joinFilters,
  setSlot,
  splitFilters,
  departmentChoice,
  departmentCondition,
} from "./filter-state";

// The spec's two examples, as stored.
const myOldTickets: Conditions = {
  all: [
    { field: "status", op: "in", value: ["new", "open", "pending"] },
    { field: "created_at", op: "lt", value: { $daysAgo: 30 } },
    { field: "assignee", op: "eq", value: { $me: true } },
  ],
};
const urgentAged: Conditions = {
  all: [
    { field: "status", op: "in", value: ["new", "open", "pending"] },
    { field: "created_at", op: "lt", value: { $daysAgo: 45 } },
    { field: "priority", op: "in", value: ["high", "urgent"] },
    { field: "assignee", op: "is_empty" },
  ],
};

describe("URL encoding", () => {
  it("round-trips conditions, non-Latin text included", () => {
    const withText: Conditions = { all: [...myOldTickets.all, { field: "subject", op: "contains", value: "Zürich 東京 é" }] };
    for (const c of [myOldTickets, urgentAged, withText, { any: [] }]) {
      const encoded = encodeFilters(c);
      expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(decodeFilters(encoded)).toEqual(c);
    }
  });

  it("treats anything else as not-conditions (old links used q for search text)", () => {
    expect(decodeFilters("printer")).toBeNull();
    expect(decodeFilters("vpn drops")).toBeNull();
    expect(decodeFilters("")).toBeNull();
    expect(decodeFilters(encodeFilters({ all: [] }).slice(0, 3))).toBeNull();
    expect(decodeFilters(btoa(JSON.stringify({ foo: 1 })).replace(/=+$/, ""))).toBeNull();
  });

  it("compares conditions by meaning, not key order", () => {
    const reordered = JSON.parse(JSON.stringify(myOldTickets).replace('"field":"status","op":"in"', '"op":"in","field":"status"'));
    expect(canonical(reordered)).toBe(canonical(myOldTickets));
    expect(canonical({ all: [] })).toBe(canonical({ any: [] }));
    expect(canonical(myOldTickets)).not.toBe(canonical(urgentAged));
  });
});

describe("slots", () => {
  it("finds each quick filter's condition and leaves the rest as extra", () => {
    const withExtra: Conditions = { all: [...urgentAged.all, { field: "subject", op: "contains", value: "vpn" }, { any: [{ field: "tags", op: "contains", value: "vip" }] }] };
    const { slots, extra } = splitFilters(withExtra);
    expect(Object.keys(slots).sort()).toEqual(["age", "assignee", "priority", "status"]);
    expect(extraCount(extra)).toBe(2);
    expect(joinFilters({ slots, extra })).toEqual(withExtra);
  });

  it("sets, replaces and clears one quick filter, keeping the others", () => {
    let c = setSlot(myOldTickets, "assignee", { field: "assignee", op: "is_empty" });
    expect(splitFilters(c).slots.assignee).toEqual({ field: "assignee", op: "is_empty" });
    c = setSlot(c, "age", null);
    expect(splitFilters(c).slots).not.toHaveProperty("age");
    expect(splitFilters(c).extra).toEqual({ all: [] });
    expect("all" in c && c.all).toHaveLength(2);
    c = setSlot(c, "custom.make", { field: "custom.make", op: "eq", value: "toyota" });
    expect(splitFilters(c).slots["custom.make"]?.value).toBe("toyota");
  });

  it("has a Department slot for one department or my departments, but not other team conditions", () => {
    const mine: Conditions = { all: [{ field: "team", op: "in", value: [{ $myTeams: true }] }] };
    expect(splitFilters(mine).slots.team).toEqual({ field: "team", op: "in", value: [{ $myTeams: true }] });
    const one = setSlot(mine, "team", { field: "team", op: "eq", value: "00000000-0000-4000-8000-00000000c001" });
    expect("all" in one && one.all).toEqual([{ field: "team", op: "eq", value: "00000000-0000-4000-8000-00000000c001" }]);
    expect(splitFilters({ all: [{ field: "team", op: "is_empty" }] }).slots).not.toHaveProperty("team");
  });

  it("shows each Department shape as its quick-filter choice, and builds the conditions back", () => {
    const id = "00000000-0000-4000-8000-00000000c001";
    // The seeded "My departments' unassigned" view stores exactly this.
    expect(departmentChoice({ field: "team", op: "in", value: [{ $myTeams: true }] })).toBe("mine");
    expect(departmentChoice({ field: "team", op: "eq", value: id })).toBe(id);
    expect(departmentChoice({ field: "team", op: "in", value: [id] })).toBe(id);
    expect(departmentChoice(undefined)).toBe("");
    // Shapes the menu can't show belong to "+ Filter".
    expect(departmentChoice({ field: "team", op: "in", value: [id, "00000000-0000-4000-8000-00000000c002"] })).toBeNull();
    expect(departmentChoice({ field: "team", op: "in", value: { $myTeams: true } })).toBeNull();
    expect(departmentCondition("mine")).toEqual({ field: "team", op: "in", value: [{ $myTeams: true }] });
    expect(departmentCondition(id)).toEqual({ field: "team", op: "eq", value: id });
    expect(departmentCondition("")).toBeNull();
  });

  it("has no slots under a top-level OR, and keeps an OR extra as a nested group", () => {
    const anyOf: Conditions = { any: [{ field: "priority", op: "eq", value: "urgent" }, { field: "assignee", op: "is_empty" }] };
    expect(splitFilters(anyOf)).toEqual({ slots: {}, extra: anyOf });
    const joined = joinFilters({ slots: { status: { field: "status", op: "in", value: ["open"] } }, extra: anyOf });
    expect(joined).toEqual({ all: [{ field: "status", op: "in", value: ["open"] }, anyOf] });
  });
});

describe("old links", () => {
  const known = { statuses: ["new", "open"], priorities: ["high", "urgent"], customTypes: { office: "dropdown", apps: "multiselect", vip: "checkbox" } };

  it("turns old filter parameters into quick filters on top of the view", () => {
    const c = fromLegacyParams(
      { all: [{ field: "status", op: "in", value: ["new", "open", "pending"] }] },
      { priority: "high", assignee: "none", sla: "soon", custom: { office: "berlin", apps: "teams", vip: "true" } },
      known,
    );
    expect("all" in c && c.all).toEqual([
      { field: "status", op: "in", value: ["new", "open", "pending"] },
      { field: "priority", op: "in", value: ["high"] },
      { field: "assignee", op: "is_empty" },
      { field: "sla_status", op: "eq", value: "breaching_soon" },
      { field: "custom.office", op: "eq", value: "berlin" },
      { field: "custom.apps", op: "contains", value: "teams" },
      { field: "custom.vip", op: "eq", value: true },
    ]);
  });

  it("replaces the view's own status, and ignores values it doesn't know", () => {
    const c = fromLegacyParams(myOldTickets, { status: "open", priority: "nope", custom: { ghost: "x" } }, known);
    expect(splitFilters(c).slots.status).toEqual({ field: "status", op: "in", value: ["open"] });
    expect("all" in c && c.all).toHaveLength(3);
  });
});
