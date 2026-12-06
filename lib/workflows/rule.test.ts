import { describe, expect, it } from "vitest";
import { ActionsSchema, validateActions, WorkflowRuleSchema } from "./rule";
import { renderTemplate } from "./template";

const defs = [
  { key: "device_type", label: "Device type", type: "dropdown" as const, options: [{ value: "laptop", label: "Laptop" }] },
  { key: "seats", label: "Seats", type: "number" as const, options: [] },
  { key: "old", label: "Old", type: "text" as const, options: [], archived: true },
];

describe("WorkflowRuleSchema", () => {
  it("accepts the spec's example rule", () => {
    const rule = WorkflowRuleSchema.parse({
      name: "Route VPN issues to Network",
      trigger: "ticket.created",
      conditions: { all: [{ field: "category", op: "eq", value: "Network" }] },
      actions: [
        { type: "set_field", field: "priority", value: "high" },
        { type: "assign", agent_id: "11111111-1111-4111-8111-111111111111" },
        { type: "add_note", body: "Auto-routed by workflow." },
      ],
    });
    expect(rule.enabled).toBe(true);
    expect(rule.stopProcessing).toBe(false);
  });

  it("needs a name, a known trigger and at least one action", () => {
    expect(WorkflowRuleSchema.safeParse({ name: "", trigger: "ticket.created", conditions: {}, actions: [{ type: "add_tag", tag: "x" }] }).success).toBe(false);
    expect(WorkflowRuleSchema.safeParse({ name: "x", trigger: "time.elapsed", conditions: {}, actions: [{ type: "add_tag", tag: "x" }] }).success).toBe(false);
    expect(WorkflowRuleSchema.safeParse({ name: "x", trigger: "ticket.created", conditions: {}, actions: [] }).success).toBe(false);
  });

  it("rejects unknown action types and extra keys", () => {
    expect(ActionsSchema.safeParse([{ type: "delete_ticket" }]).success).toBe(false);
    expect(ActionsSchema.safeParse([{ type: "add_tag", tag: "x", extra: 1 }]).success).toBe(false);
    expect(ActionsSchema.safeParse([{ type: "run_ai_step", step: "change_settings" }]).success).toBe(false);
  });
});

describe("validateActions", () => {
  it("checks set_field values against built-in lists and custom field schemas", () => {
    const issues = validateActions(
      [
        { type: "set_field", field: "priority", value: "high" },
        { type: "set_field", field: "status", value: "done" },
        { type: "set_field", field: "custom.device_type", value: "laptop" },
        { type: "set_field", field: "custom.device_type", value: "tablet" },
        { type: "set_field", field: "custom.seats", value: "ten" },
        { type: "set_field", field: "custom.old", value: "x" },
        { type: "set_field", field: "assignee", value: "x" },
        { type: "set_field", field: "custom.seats", value: null },
        { type: "add_tag", tag: "vip" },
      ],
      defs,
    );
    expect(issues.map((i) => i.path)).toEqual(["actions.1", "actions.3", "actions.4", "actions.5", "actions.6"]);
  });
});

describe("renderTemplate", () => {
  const context = {
    ticket: { number: 42, subject: "VPN drops", status: "open", priority: "high", category: null },
    requester: { name: null, email: "sam@acme-robotics.example" },
    custom: { device_type: "Laptop" },
  };

  it("fills placeholders, case and spacing don't matter", () => {
    expect(renderTemplate("Hi {{requester.name}}, #{{ ticket.number }} ({{Custom.device_type}})", context)).toBe(
      "Hi sam@acme-robotics.example, #42 (Laptop)",
    );
  });

  it("leaves unknown placeholders empty and other braces alone", () => {
    expect(renderTemplate("{{custom.gone}}|{{nope.x}}|{not a placeholder}", context)).toBe("||{not a placeholder}");
  });

  it("fills the helpdesk name, and leaves it empty when the caller has none", () => {
    expect(renderTemplate("Thanks for contacting {{helpdesk.name}}.", { ...context, helpdesk: { name: "Acme IT" } })).toBe(
      "Thanks for contacting Acme IT.",
    );
    expect(renderTemplate("[{{helpdesk.name}}]", context)).toBe("[]");
  });
});
