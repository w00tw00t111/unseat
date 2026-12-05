import { describe, expect, it } from "vitest";
import {
  buildFieldCatalog,
  ConditionsSchema,
  evaluateConditions,
  fieldsUsed,
  MAX_CONDITIONS,
  validateConditions,
  type Conditions,
  type TicketFacts,
} from "./conditions";

const catalog = buildFieldCatalog([
  { key: "device_type", label: "Device type", type: "dropdown", options: [{ value: "laptop", label: "Laptop" }, { value: "phone", label: "Phone" }] },
  { key: "affected_apps", label: "Affected apps", type: "multiselect", options: [{ value: "vpn", label: "VPN" }, { value: "email", label: "Email" }] },
  { key: "seats", label: "Seats", type: "number" },
  { key: "renewal", label: "Renewal date", type: "date" },
  { key: "vip", label: "VIP", type: "checkbox" },
  { key: "owner", label: "Owner", type: "agent" },
  { key: "old_field", label: "Old field", type: "text", archived: true },
]);

const AGENT = "11111111-1111-4111-8111-111111111111";

function facts(values: Record<string, unknown> = {}): TicketFacts {
  return {
    catalog,
    values: {
      subject: "VPN keeps dropping on my laptop",
      status: "open",
      priority: "normal",
      category: "Network",
      tags: ["remote", "VPN"],
      assignee: null,
      requester_email: "sam@acme-robotics.example",
      channel: "email",
      created_at: "2026-12-05T09:30:00.000Z",
      first_response_breached: false,
      "custom.device_type": "laptop",
      "custom.affected_apps": ["vpn"],
      "custom.seats": 12,
      "custom.renewal": "2027-01-15",
      "custom.vip": true,
      "custom.owner": AGENT,
      ...values,
    },
  };
}

const match = (conditions: Conditions, values?: Record<string, unknown>, changes?: Parameters<typeof evaluateConditions>[2]) =>
  evaluateConditions(ConditionsSchema.parse(conditions), facts(values), changes);

describe("ConditionsSchema", () => {
  it("accepts the spec's example (nested all/any, custom fields)", () => {
    const parsed = ConditionsSchema.parse({
      all: [
        { field: "category", op: "eq", value: "Network" },
        { any: [{ field: "subject", op: "contains", value: "VPN" }, { field: "custom.device_type", op: "eq", value: "laptop" }] },
      ],
    });
    expect("all" in parsed && parsed.all).toHaveLength(2);
  });

  it("treats {} (the database default) as 'always matches'", () => {
    expect(ConditionsSchema.parse({})).toEqual({ all: [] });
    expect(match({ all: [] })).toBe(true);
    expect(match({ any: [] })).toBe(true);
  });

  it("rejects unknown operators, extra keys and bare conditions", () => {
    expect(ConditionsSchema.safeParse({ all: [{ field: "status", op: "like", value: "x" }] }).success).toBe(false);
    expect(ConditionsSchema.safeParse({ all: [], extra: 1 }).success).toBe(false);
    expect(ConditionsSchema.safeParse({ field: "status", op: "eq", value: "open" }).success).toBe(false);
    expect(ConditionsSchema.safeParse({ all: [], any: [] }).success).toBe(false);
  });

  it("limits nesting depth and the number of conditions", () => {
    const deep = { all: [{ any: [{ all: [{ any: [{ field: "status", op: "eq", value: "open" }] }] }] }] };
    expect(ConditionsSchema.safeParse(deep).success).toBe(false);
    const ok = { all: [{ any: [{ all: [{ field: "status", op: "eq", value: "open" }] }] }] };
    expect(ConditionsSchema.safeParse(ok).success).toBe(true);
    const many = { all: Array.from({ length: MAX_CONDITIONS + 1 }, () => ({ field: "status", op: "eq", value: "open" })) };
    expect(ConditionsSchema.safeParse(many).success).toBe(false);
  });
});

describe("evaluateConditions: text", () => {
  it("compares case-insensitively and trims", () => {
    expect(match({ all: [{ field: "category", op: "eq", value: "  network " }] })).toBe(true);
    expect(match({ all: [{ field: "subject", op: "contains", value: "vpn" }] })).toBe(true);
    expect(match({ all: [{ field: "subject", op: "not_contains", value: "printer" }] })).toBe(true);
    expect(match({ all: [{ field: "category", op: "neq", value: "Network" }] })).toBe(false);
    expect(match({ all: [{ field: "category", op: "in", value: ["Hardware", "network"] }] })).toBe(true);
    expect(match({ all: [{ field: "category", op: "not_in", value: ["Hardware"] }] })).toBe(true);
  });

  it("handles empty values", () => {
    expect(match({ all: [{ field: "category", op: "is_empty" }] }, { category: "  " })).toBe(true);
    expect(match({ all: [{ field: "category", op: "is_not_empty" }] }, { category: null })).toBe(false);
    // A missing value is never equal to anything, so neq / not_in match it.
    expect(match({ all: [{ field: "category", op: "eq", value: "Network" }] }, { category: null })).toBe(false);
    expect(match({ all: [{ field: "category", op: "neq", value: "Network" }] }, { category: null })).toBe(true);
  });
});

describe("evaluateConditions: enums, numbers, dates, checkboxes, people", () => {
  it("orders priority for gt / lt", () => {
    expect(match({ all: [{ field: "priority", op: "gt", value: "low" }] })).toBe(true);
    expect(match({ all: [{ field: "priority", op: "gt", value: "normal" }] })).toBe(false);
    expect(match({ all: [{ field: "priority", op: "lt", value: "urgent" }] })).toBe(true);
    expect(match({ all: [{ field: "priority", op: "in", value: ["high", "urgent"] }] }, { priority: "urgent" })).toBe(true);
  });

  it("compares numbers as numbers, including numeric strings", () => {
    expect(match({ all: [{ field: "custom.seats", op: "gt", value: 10 }] })).toBe(true);
    expect(match({ all: [{ field: "custom.seats", op: "lt", value: "9" }] })).toBe(false);
    expect(match({ all: [{ field: "custom.seats", op: "eq", value: "12" }] })).toBe(true);
    expect(match({ all: [{ field: "custom.seats", op: "gt", value: 1 }] }, { "custom.seats": null })).toBe(false);
  });

  it("compares dates by time, and eq by calendar day", () => {
    expect(match({ all: [{ field: "custom.renewal", op: "lt", value: "2027-02-01" }] })).toBe(true);
    expect(match({ all: [{ field: "custom.renewal", op: "gt", value: "2027-02-01" }] })).toBe(false);
    expect(match({ all: [{ field: "created_at", op: "eq", value: "2026-12-05" }] })).toBe(true);
    expect(match({ all: [{ field: "created_at", op: "gt", value: "2026-12-05T09:00:00Z" }] })).toBe(true);
  });

  it("treats an unset checkbox as no", () => {
    expect(match({ all: [{ field: "custom.vip", op: "eq", value: true }] })).toBe(true);
    expect(match({ all: [{ field: "custom.vip", op: "eq", value: false }] }, { "custom.vip": null })).toBe(true);
    expect(match({ all: [{ field: "first_response_breached", op: "neq", value: true }] })).toBe(true);
  });

  it("compares people by id", () => {
    expect(match({ all: [{ field: "custom.owner", op: "eq", value: AGENT }] })).toBe(true);
    expect(match({ all: [{ field: "assignee", op: "is_empty" }] })).toBe(true);
    expect(match({ all: [{ field: "assignee", op: "in", value: [AGENT] }] }, { assignee: AGENT })).toBe(true);
  });
});

describe("evaluateConditions: lists (tags, multi-select)", () => {
  it("contains means 'includes this value'", () => {
    expect(match({ all: [{ field: "tags", op: "contains", value: "vpn" }] })).toBe(true);
    expect(match({ all: [{ field: "tags", op: "not_contains", value: "billing" }] })).toBe(true);
    expect(match({ all: [{ field: "custom.affected_apps", op: "contains", value: "email" }] })).toBe(false);
  });

  it("in means any overlap; not_in means none; eq means the same set", () => {
    expect(match({ all: [{ field: "tags", op: "in", value: ["billing", "remote"] }] })).toBe(true);
    expect(match({ all: [{ field: "tags", op: "not_in", value: ["billing"] }] })).toBe(true);
    expect(match({ all: [{ field: "tags", op: "eq", value: ["vpn", "REMOTE"] }] })).toBe(true);
    expect(match({ all: [{ field: "tags", op: "is_empty" }] }, { tags: [] })).toBe(true);
  });
});

describe("evaluateConditions: changed_to", () => {
  it("matches only when the update changed the field to the value", () => {
    const rule: Conditions = { all: [{ field: "priority", op: "changed_to", value: "urgent" }] };
    expect(match(rule, { priority: "urgent" }, { priority: { from: "normal", to: "urgent" } })).toBe(true);
    expect(match(rule, { priority: "urgent" }, { priority: { from: "normal", to: "high" } })).toBe(false);
    // No changes passed (created tickets, dry runs): never matches.
    expect(match(rule, { priority: "urgent" })).toBe(false);
  });

  it("without a value means 'changed at all'", () => {
    expect(match({ all: [{ field: "custom.device_type", op: "changed_to" }] }, {}, { "custom.device_type": { from: null, to: "laptop" } })).toBe(true);
    expect(match({ all: [{ field: "custom.device_type", op: "changed_to" }] }, {}, { status: { from: "new", to: "open" } })).toBe(false);
  });

  it("on lists, matches a value that was just added", () => {
    const rule: Conditions = { all: [{ field: "tags", op: "changed_to", value: "vip" }] };
    expect(match(rule, {}, { tags: { from: ["remote"], to: ["remote", "vip"] } })).toBe(true);
    expect(match(rule, {}, { tags: { from: ["vip"], to: ["vip", "remote"] } })).toBe(false);
  });
});

describe("evaluateConditions: groups and missing fields", () => {
  it("all needs every child, any needs one", () => {
    const rule: Conditions = {
      all: [
        { field: "category", op: "eq", value: "Network" },
        { any: [{ field: "subject", op: "contains", value: "printer" }, { field: "custom.device_type", op: "eq", value: "laptop" }] },
      ],
    };
    expect(match(rule)).toBe(true);
    expect(match(rule, { "custom.device_type": "phone" })).toBe(false);
  });

  it("a deleted custom field counts as empty and never throws", () => {
    expect(match({ all: [{ field: "custom.gone", op: "is_empty" }] })).toBe(true);
    expect(match({ all: [{ field: "custom.gone", op: "eq", value: "x" }] })).toBe(false);
  });
});

describe("validateConditions", () => {
  const issues = (c: unknown) => validateConditions(ConditionsSchema.parse(c), catalog);

  it("passes a sensible rule", () => {
    expect(
      issues({
        all: [
          { field: "priority", op: "gt", value: "normal" },
          { field: "custom.device_type", op: "in", value: ["laptop"] },
          { field: "custom.renewal", op: "lt", value: "2027-01-01" },
          { field: "custom.vip", op: "eq", value: true },
          { field: "custom.old_field", op: "is_empty" },
          { field: "priority", op: "changed_to" },
          { field: "tags", op: "eq", value: ["vpn", "remote"] },
        ],
      }),
    ).toEqual([]);
  });

  it("names the problem and where it is", () => {
    const found = issues({
      all: [
        { field: "nope", op: "eq", value: "x" },
        { any: [{ field: "custom.seats", op: "contains", value: "1" }] },
        { field: "custom.seats", op: "gt", value: "lots" },
        { field: "status", op: "gt", value: "open" },
        { field: "custom.device_type", op: "eq", value: "tablet" },
        { field: "custom.renewal", op: "eq", value: "next week" },
        { field: "status", op: "in", value: [] },
        { field: "assignee", op: "eq", value: "bob" },
        { field: "subject", op: "eq" },
      ],
    });
    expect(found.map((i) => i.path)).toEqual([
      "all.0",
      "all.1.any.0",
      "all.2",
      "all.3",
      "all.4",
      "all.5",
      "all.6",
      "all.7",
      "all.8",
    ]);
    expect(found[0].message).toContain("Unknown field");
    expect(found[4].message).toContain("isn't one of the options");
  });
});

describe("fieldsUsed", () => {
  it("lists every field a rule mentions, once", () => {
    expect(
      fieldsUsed({ all: [{ field: "status", op: "eq", value: "open" }, { any: [{ field: "status", op: "neq", value: "new" }, { field: "tags", op: "is_empty" }] }] }),
    ).toEqual(["status", "tags"]);
  });
});
