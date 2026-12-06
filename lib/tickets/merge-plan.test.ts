import { describe, expect, it } from "vitest";
import type { FieldDefForSchema } from "@/lib/fields/schema";
import { MAX_TAGS, planMerge, type PlanInput, type PlanTicket } from "./merge-plan";

const ticket = (number: number, over: Partial<PlanTicket> = {}): PlanTicket => ({
  number,
  status: "open",
  priority: "normal",
  category: null,
  assigneeId: null,
  teamId: "team-a",
  tags: [],
  custom: {},
  ...over,
});

const make: FieldDefForSchema = {
  key: "make",
  label: "Make",
  type: "dropdown",
  options: [
    { value: "toyota", label: "Toyota" },
    { value: "honda", label: "Honda" },
  ],
};
const model: FieldDefForSchema = {
  key: "model",
  label: "Model",
  type: "dropdown",
  dependsOn: "make",
  options: [
    { value: "corolla", label: "Corolla", parent: "toyota" },
    { value: "civic", label: "Civic", parent: "honda" },
  ],
};
const apps: FieldDefForSchema = {
  key: "apps",
  label: "Apps",
  type: "multiselect",
  options: [
    { value: "outlook", label: "Outlook" },
    { value: "teams", label: "Teams" },
    { value: "excel", label: "Excel" },
  ],
};
const office: FieldDefForSchema = { key: "office", label: "Office", type: "text", options: [] };
const defs = [make, model, apps, office];

const plan = (over: Partial<PlanInput> & Pick<PlanInput, "primary" | "secondaries">) =>
  planMerge({ defs, assigneesWhoSeePrimary: new Set(), ...over });

describe("planMerge: built-in fields", () => {
  it("shows no rows and changes nothing when the tickets agree", () => {
    const result = plan({ primary: ticket(1), secondaries: [ticket(2)] });
    expect(result.rows).toEqual([]);
    expect(result.patch).toEqual({});
  });

  it("takes the highest priority of all tickets", () => {
    const result = plan({ primary: ticket(1, { priority: "low" }), secondaries: [ticket(2, { priority: "urgent" }), ticket(3, { priority: "high" })] });
    const row = result.rows.find((r) => r.field === "priority")!;
    expect(row.defaultNumber).toBe(2);
    expect(row.value).toBe("urgent");
    expect(result.patch.priority).toBe("urgent");
  });

  it("reopens a resolved primary when a merged ticket is still being worked", () => {
    const result = plan({ primary: ticket(1, { status: "resolved" }), secondaries: [ticket(2, { status: "pending" })] });
    const row = result.rows.find((r) => r.field === "status")!;
    expect(row.defaultNumber).toBeNull();
    expect(row.value).toBe("open");
    expect(result.patch.status).toBe("open");
  });

  it("keeps a resolved primary resolved when the others are resolved too", () => {
    const result = plan({ primary: ticket(1, { status: "resolved" }), secondaries: [ticket(2, { status: "resolved" })] });
    expect(result.patch.status).toBeUndefined();
  });

  it("keeps the primary's status otherwise", () => {
    const result = plan({ primary: ticket(1, { status: "pending" }), secondaries: [ticket(2, { status: "new" })] });
    expect(result.rows.find((r) => r.field === "status")!.value).toBe("pending");
    expect(result.patch.status).toBeUndefined();
  });

  it("fills an unassigned primary with the first secondary assignee who can see it", () => {
    const result = plan({
      primary: ticket(1),
      secondaries: [ticket(2, { assigneeId: "blind" }), ticket(3, { assigneeId: "sees" })],
      assigneesWhoSeePrimary: new Set(["sees"]),
    });
    expect(result.patch.assigneeId).toBe("sees");
    expect(result.rows.find((r) => r.field === "assignee")!.defaultNumber).toBe(3);
  });

  it("keeps the primary's assignee and department", () => {
    const result = plan({
      primary: ticket(1, { assigneeId: "kim" }),
      secondaries: [ticket(2, { assigneeId: "sam", teamId: "team-b" })],
      assigneesWhoSeePrimary: new Set(["sam"]),
    });
    expect(result.patch).toEqual({});
    expect(result.rows.map((r) => r.field).sort()).toEqual(["assignee", "team"]);
  });

  it("takes the category from the first secondary that has one when the primary's is empty", () => {
    const result = plan({ primary: ticket(1), secondaries: [ticket(2), ticket(3, { category: "Email" }), ticket(4, { category: "VPN" })] });
    expect(result.patch.category).toBe("Email");
  });

  it("applies the agent's choice for a row", () => {
    const result = plan({
      primary: ticket(1, { priority: "low", teamId: "team-a" }),
      secondaries: [ticket(2, { priority: "urgent", teamId: "team-b" })],
      choices: { priority: 1, team: 2 },
    });
    expect(result.patch.priority).toBeUndefined();
    expect(result.patch.teamId).toBe("team-b");
    expect(result.rows.find((r) => r.field === "team")!.chosenNumber).toBe(2);
    expect(result.badChoices).toEqual([]);
  });

  it("reports choices for rows that don't exist or tickets outside the merge", () => {
    const result = plan({
      primary: ticket(1, { priority: "low" }),
      secondaries: [ticket(2, { priority: "high" })],
      choices: { priority: 9, category: 2, "custom.nope": 1 },
    });
    expect(result.badChoices.sort()).toEqual(["category", "custom.nope", "priority"]);
  });
});

describe("planMerge: custom fields", () => {
  it("fills an empty single-value field from the oldest secondary that has a value", () => {
    const result = plan({ primary: ticket(1), secondaries: [ticket(2, { custom: { office: "Leeds" } }), ticket(3, { custom: { office: "York" } })] });
    expect(result.patch.custom).toEqual({ office: "Leeds" });
  });

  it("keeps the primary's single value when it has one", () => {
    const result = plan({ primary: ticket(1, { custom: { office: "Hull" } }), secondaries: [ticket(2, { custom: { office: "Leeds" } })] });
    expect(result.patch.custom).toBeUndefined();
    expect(result.rows.find((r) => r.field === "custom.office")!.value).toBe("Hull");
  });

  it("combines multiselect values, dropping options that no longer exist", () => {
    const result = plan({
      primary: ticket(1, { custom: { apps: ["outlook"] } }),
      secondaries: [ticket(2, { custom: { apps: ["teams", "retired"] } }), ticket(3, { custom: { apps: ["outlook", "excel"] } })],
    });
    expect(result.patch.custom).toEqual({ apps: ["outlook", "teams", "excel"] });
    expect(result.rows.find((r) => r.field === "custom.apps")!.defaultNumber).toBeNull();
  });

  it("takes a multiselect from one ticket when the agent picks it", () => {
    const result = plan({
      primary: ticket(1, { custom: { apps: ["outlook"] } }),
      secondaries: [ticket(2, { custom: { apps: ["teams"] } })],
      choices: { "custom.apps": 1 },
    });
    expect(result.patch.custom).toBeUndefined();
  });

  it("never fills from an archived field", () => {
    const result = planMerge({
      defs: [{ ...office, archived: true }],
      assigneesWhoSeePrimary: new Set(),
      primary: ticket(1),
      secondaries: [ticket(2, { custom: { office: "Leeds" } })],
    });
    expect(result.patch.custom).toBeUndefined();
    expect(result.rows).toEqual([]);
  });

  it("ignores stored values that are no longer valid options", () => {
    const result = plan({ primary: ticket(1), secondaries: [ticket(2, { custom: { make: "ford" } })] });
    expect(result.patch.custom).toBeUndefined();
  });
});

describe("planMerge: dependent dropdown chains", () => {
  it("shows a chain as one row", () => {
    const result = plan({
      primary: ticket(1, { custom: { make: "toyota", model: "corolla" } }),
      secondaries: [ticket(2, { custom: { make: "honda", model: "civic" } })],
    });
    const chainRows = result.rows.filter((r) => r.field.startsWith("custom."));
    expect(chainRows.map((r) => r.field)).toEqual(["custom.make"]);
    expect(chainRows[0].kind).toBe("chain");
    expect(chainRows[0].members).toEqual(["make", "model"]);
    expect(chainRows[0].label).toBe("Make › Model");
  });

  it("never mixes a parent from one ticket with a child from another", () => {
    // The primary has a Make but no Model; the secondary has a full chain
    // under another Make. The primary's chain wins whole: no Civic under Toyota.
    const result = plan({
      primary: ticket(1, { custom: { make: "toyota" } }),
      secondaries: [ticket(2, { custom: { make: "honda", model: "civic" } })],
    });
    expect(result.patch.custom).toBeUndefined();
  });

  it("takes the whole chain from the first secondary when the primary's is empty", () => {
    const result = plan({
      primary: ticket(1),
      secondaries: [ticket(2, { custom: { make: "honda", model: "civic" } }), ticket(3, { custom: { make: "toyota", model: "corolla" } })],
    });
    expect(result.patch.custom).toEqual({ make: "honda", model: "civic" });
  });

  it("clears the child when the agent picks a ticket whose chain is shorter", () => {
    const result = plan({
      primary: ticket(1, { custom: { make: "toyota", model: "corolla" } }),
      secondaries: [ticket(2, { custom: { make: "honda" } })],
      choices: { "custom.model": 2 },
    });
    expect(result.patch.custom).toEqual({ make: "honda", model: null });
    expect(result.badChoices).toEqual([]);
  });

  it("drops a stored child that doesn't fit its parent", () => {
    const result = plan({ primary: ticket(1), secondaries: [ticket(2, { custom: { make: "toyota", model: "civic" } })] });
    expect(result.patch.custom).toEqual({ make: "toyota" });
  });
});

describe("planMerge: tags", () => {
  it("unions tags, the primary's first", () => {
    const result = plan({ primary: ticket(1, { tags: ["vpn"] }), secondaries: [ticket(2, { tags: ["VPN", "laptop"] })] });
    expect(result.tags).toEqual({ next: ["vpn", "laptop"], added: ["laptop"], dropped: [] });
  });

  it("keeps the primary's tags and drops the rest past the cap", () => {
    const own = Array.from({ length: MAX_TAGS - 1 }, (_, i) => `t${i}`);
    const result = plan({ primary: ticket(1, { tags: own }), secondaries: [ticket(2, { tags: ["a", "b", "c"] })] });
    expect(result.tags.next).toHaveLength(MAX_TAGS);
    expect(result.tags.added).toEqual(["a"]);
    expect(result.tags.dropped).toEqual(["b", "c"]);
  });
});
