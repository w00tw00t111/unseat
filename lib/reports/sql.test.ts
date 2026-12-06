import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { OTHER_GROUP, chainOptions, fieldFilters, groupSpec, labelFor, type ReportField } from "./sql";

/** The SQL text and bound values a fragment becomes. */
const render = (fragment: SQL) => new PgDialect().sqlToQuery(fragment);

const fields: ReportField[] = [
  { key: "device_type", label: "Device type", type: "dropdown", options: [{ value: "laptop", label: "Laptop" }], archived: false },
  { key: "notes", label: "Notes", type: "paragraph", options: [], archived: false },
  { key: "renewal", label: "Renewal date", type: "date", options: [], archived: false },
  { key: "approver", label: "Approver", type: "agent", options: [], archived: false },
  { key: "vip", label: "VIP", type: "checkbox", options: [], archived: false },
];

describe("grouping", () => {
  it("labels every kind of field", () => {
    const users = new Map([["8b1c9a1e-0000-4000-8000-000000000001", "Ava Agent"]]);
    expect(labelFor("pending", groupSpec("status", fields).labelling, users)).toBe("Pending");
    expect(labelFor(null, groupSpec("assignee", fields).labelling, users)).toBe("Unassigned");
    expect(labelFor("8b1c9a1e-0000-4000-8000-000000000001", groupSpec("assignee", fields).labelling, users)).toBe("Ava Agent");
    expect(labelFor("8b1c9a1e-0000-4000-8000-000000000001", groupSpec("custom.approver", fields).labelling, users)).toBe("Ava Agent");
    expect(labelFor("laptop", groupSpec("custom.device_type", fields).labelling, users)).toBe("Laptop");
    expect(labelFor("2026-11", groupSpec("custom.renewal", fields).labelling, users)).toBe("Nov 2026");
    expect(labelFor("true", groupSpec("custom.vip", fields).labelling, users)).toBe("Yes");
    expect(labelFor(null, groupSpec("category", fields).labelling, users)).toBe("(none)");
    expect(labelFor(OTHER_GROUP, groupSpec("category", fields).labelling, users)).toBe("Other");
  });

  it("refuses unknown fields and long text", () => {
    expect(() => groupSpec("custom.nope", fields)).toThrow();
    expect(() => groupSpec("custom.notes", fields)).toThrow();
    expect(() => groupSpec("subject", fields)).toThrow();
  });
});

describe("dependent fields", () => {
  const chain: ReportField[] = [
    { key: "make", label: "Make", type: "dropdown", archived: false, options: [{ value: "toyota", label: "Toyota" }, { value: "ford", label: "Ford" }] },
    {
      key: "model",
      label: "Model",
      type: "dropdown",
      archived: false,
      dependsOn: "make",
      options: [
        { value: "corolla", label: "Corolla", parent: "toyota" },
        { value: "focus", label: "Focus", parent: "ford" },
      ],
    },
    {
      key: "color",
      label: "Color",
      type: "dropdown",
      archived: false,
      dependsOn: "model",
      options: [
        { value: "blue", label: "Blue", parent: "corolla" },
        { value: "blue_2", label: "Blue", parent: "focus" },
      ],
    },
  ];

  it("labels each option with its whole chain", () => {
    expect(chainOptions(chain[0], chain)).toEqual(chain[0].options);
    expect(chainOptions(chain[1], chain).map((o) => o.label)).toEqual(["Toyota › Corolla", "Ford › Focus"]);
    // The two "Blue"s can be told apart.
    expect(chainOptions(chain[2], chain)).toEqual([
      { value: "blue", label: "Toyota › Corolla › Blue" },
      { value: "blue_2", label: "Ford › Focus › Blue" },
    ]);
  });

  it("uses the chain labels when grouping by a child field", () => {
    const users = new Map<string, string>();
    expect(labelFor("focus", groupSpec("custom.model", chain).labelling, users)).toBe("Ford › Focus");
    expect(labelFor("blue_2", groupSpec("custom.color", chain).labelling, users)).toBe("Ford › Focus › Blue");
    expect(labelFor("toyota", groupSpec("custom.make", chain).labelling, users)).toBe("Toyota");
  });

  it("falls back to the option's own label when the parent is missing", () => {
    const orphan: ReportField = { ...chain[1], options: [{ value: "x", label: "X", parent: "gone" }] };
    expect(chainOptions(orphan, [chain[0], orphan])[0].label).toBe("X");
    expect(chainOptions({ ...chain[1], dependsOn: "deleted" }, chain)[0].label).toBe("Corolla");
  });
});

describe("department filter and grouping", () => {
  it("filters by department including sub-departments, and by no department", () => {
    const where = render(fieldFilters({ team: ["5f0c3f3e-1111-4222-8333-944455556666", "none"] }, []));
    expect(where.sql).toContain("t.team_id in (with recursive scope");
    expect(where.sql).toContain("t.team_id is null");
    expect(where.params).toContain("5f0c3f3e-1111-4222-8333-944455556666");
  });
  it("groups by department under a Department label", () => {
    const spec = groupSpec("team", []);
    expect(spec.label).toBe("Department");
    expect(spec.labelling).toEqual({ kind: "team" });
    expect(labelFor("abc", spec.labelling, new Map(), new Map([["abc", "IT › Network"]]))).toBe("IT › Network");
    expect(labelFor(null, spec.labelling, new Map())).toBe("(none)");
  });
});
