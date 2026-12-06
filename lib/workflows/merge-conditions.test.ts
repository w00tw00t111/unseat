// v1.3: the "Is merged" and "Link types" conditions, the ticket.merged
// trigger's placeholders, and the trigger in the "When" picker. The SQL side
// is checked against these in conditions-sql.db.test.ts.

import { describe, expect, it } from "vitest";
import { buildFieldCatalog, evaluateConditions, validateConditions, WATCH_ONLY_FIELDS, type TicketFacts } from "./conditions";
import { TRIGGER_LABELS, WorkflowRuleSchema } from "./rule";
import { mergeTemplateValues, renderTemplate, TRIGGER_PLACEHOLDERS, type TemplateContext } from "./template";

const catalog = buildFieldCatalog([]);
const facts = (values: Record<string, unknown>): TicketFacts => ({ catalog, values });

describe("Is merged", () => {
  it("matches merged tickets, and treats a missing value as not merged", () => {
    const merged = { all: [{ field: "is_merged", op: "eq" as const, value: true }] };
    expect(evaluateConditions(merged, facts({ is_merged: true }))).toBe(true);
    expect(evaluateConditions(merged, facts({ is_merged: false }))).toBe(false);
    expect(evaluateConditions({ all: [{ field: "is_merged", op: "eq", value: false }] }, facts({}))).toBe(true);
  });

  it("can't be watched for a change (merges have their own trigger)", () => {
    expect(WATCH_ONLY_FIELDS.has("is_merged")).toBe(true);
    expect(validateConditions({ all: [{ field: "is_merged", op: "changed_to", value: true }] }, catalog)).toHaveLength(1);
  });
});

describe("Link types", () => {
  const ticket = facts({ link_type: ["duplicate_of", "related"] });

  it("says whether the ticket has a link of a type", () => {
    expect(evaluateConditions({ all: [{ field: "link_type", op: "contains", value: "duplicate_of" }] }, ticket)).toBe(true);
    expect(evaluateConditions({ all: [{ field: "link_type", op: "contains", value: "parent_of" }] }, ticket)).toBe(false);
    expect(evaluateConditions({ all: [{ field: "link_type", op: "not_contains", value: "parent_of" }] }, ticket)).toBe(true);
    expect(evaluateConditions({ all: [{ field: "link_type", op: "in", value: ["parent_of", "related"] }] }, ticket)).toBe(true);
    expect(evaluateConditions({ all: [{ field: "link_type", op: "is_empty" }] }, facts({ link_type: [] }))).toBe(true);
  });

  it("offers every link type with a readable label, and refuses changed to", () => {
    expect(catalog.link_type.options?.map((o) => o.value)).toEqual(["parent_of", "merged_into", "split_from", "cloned_from", "duplicate_of", "related"]);
    expect(catalog.link_type.options?.find((o) => o.value === "duplicate_of")?.label).toBe("Duplicate of");
    expect(validateConditions({ all: [{ field: "link_type", op: "contains", value: "related" }] }, catalog)).toEqual([]);
    expect(validateConditions({ all: [{ field: "link_type", op: "changed_to", value: "related" }] }, catalog)).toHaveLength(1);
  });
});

describe("ticket.merged", () => {
  const base: TemplateContext = {
    ticket: { number: 100, subject: "Printer offline", status: "open", priority: "high", category: null },
    requester: { name: "Pat", email: "pat@example.com" },
    custom: {},
  };

  it("fills {{merge.secondary_numbers}} and {{merge.count}}", () => {
    const body = "Merged {{merge.count}} tickets into #{{ticket.number}}: {{merge.secondary_numbers}}.";
    expect(renderTemplate(body, { ...base, merge: mergeTemplateValues([102, 103]) })).toBe("Merged 2 tickets into #100: #102, #103.");
  });

  it("leaves the merge placeholders empty on other triggers", () => {
    expect(renderTemplate("[{{merge.count}}][{{merge.secondary_numbers}}]", base)).toBe("[][]");
  });

  it("is a trigger the editor offers, with its own placeholders", () => {
    expect(TRIGGER_LABELS["ticket.merged"]).toBe("Other tickets are merged into this one");
    expect(TRIGGER_PLACEHOLDERS["ticket.merged"]).toEqual(["{{merge.secondary_numbers}}", "{{merge.count}}"]);
    const rule = WorkflowRuleSchema.safeParse({
      name: "Possible incident",
      trigger: "ticket.merged",
      conditions: { all: [{ field: "priority", op: "eq", value: "urgent" }] },
      actions: [{ type: "add_note", body: "Absorbed {{merge.count}} duplicates." }],
    });
    expect(rule.success).toBe(true);
  });
});
