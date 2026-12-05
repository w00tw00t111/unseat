import { describe, expect, it } from "vitest";
import { OTHER_GROUP, groupSpec, labelFor, type ReportField } from "./sql";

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
