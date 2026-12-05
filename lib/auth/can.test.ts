import { describe, expect, it } from "vitest";
import { aiActor, systemActor, userActor, workflowActor, type Actor } from "./actor";
import { assertCan, can, ACTIONS } from "./can";
import { Forbidden } from "@/lib/errors";

const admin = userActor({ id: "u-admin", role: "admin" });
const agent = userActor({ id: "u-agent", role: "agent" });
const requester = userActor({ id: "u-req", role: "requester" });

describe("can()", () => {
  it("lets admins and the system do everything", () => {
    for (const action of ACTIONS) {
      expect(can(admin, action)).toBe(true);
      expect(can(systemActor(), action)).toBe(true);
    }
  });

  it("lets agents work tickets but not manage settings, users, fields or workflows", () => {
    expect(can(agent, "ticket.reply")).toBe(true);
    expect(can(agent, "kb.write")).toBe(true);
    expect(can(agent, "reports.read")).toBe(true);
    expect(can(agent, "settings.manage")).toBe(false);
    expect(can(agent, "users.manage")).toBe(false);
    expect(can(agent, "fields.manage")).toBe(false);
    expect(can(agent, "workflows.manage")).toBe(false);
  });

  it("never lets the AI run privileged actions (Rule 8)", () => {
    const privileged = [
      "settings.manage",
      "users.manage",
      "workflows.manage",
      "fields.manage",
      "sla.manage",
      "kb.write",
      "actions.approve",
    ] as const;
    for (const action of privileged) {
      expect(can(aiActor(), action)).toBe(false);
      expect(can(workflowActor("wf-1"), action)).toBe(false);
    }
    expect(can(aiActor(), "ticket.update")).toBe(true);
    expect(can(aiActor(), "ticket.note")).toBe(true);
  });

  it("lets requesters read only their own tickets", () => {
    expect(can(requester, "ticket.read", { requesterId: "u-req" })).toBe(true);
    expect(can(requester, "ticket.read", { requesterId: "someone-else" })).toBe(false);
    expect(can(requester, "ticket.read")).toBe(false);
    expect(can(requester, "ticket.reply", { requesterId: "u-req" })).toBe(false);
  });

  it("limits API keys to their scopes and never grants admin actions", () => {
    const key: Actor = { type: "api_key", id: "k1", role: null, scopes: ["tickets:read"] };
    expect(can(key, "ticket.read")).toBe(true);
    expect(can(key, "ticket.update")).toBe(false);
    const all: Actor = {
      type: "mcp",
      id: "t1",
      role: null,
      scopes: ["tickets:read", "tickets:write", "kb:read", "reports:read"],
    };
    expect(can(all, "settings.manage")).toBe(false);
    expect(can(all, "users.manage")).toBe(false);
  });

  it("assertCan throws Forbidden", () => {
    expect(() => assertCan(agent, "settings.manage")).toThrow(Forbidden);
    expect(() => assertCan(agent, "ticket.read")).not.toThrow();
  });
});
