import { describe, expect, it } from "vitest";
import { aiActor, systemActor, userActor, wallboardActor, workflowActor, type Actor } from "./actor";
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

describe("can(): saved ticket views", () => {
  const otherAgent = userActor({ id: "u-agent-2", role: "agent" });
  const apiKey: Actor = { type: "api_key", id: "k-1", role: null, scopes: ["tickets:read", "tickets:write"] };

  it("lets any agent or admin make a private view, and only its creator see or change it", () => {
    for (const actor of [agent, admin]) {
      expect(can(actor, "views.private.manage")).toBe(true); // a new one
      expect(can(actor, "views.private.manage", { createdBy: actor.id, visibility: "private" })).toBe(true);
    }
    // Someone else's private view: not even an admin.
    expect(can(otherAgent, "views.private.manage", { createdBy: agent.id, visibility: "private" })).toBe(false);
    expect(can(admin, "views.private.manage", { createdBy: agent.id, visibility: "private" })).toBe(false);
    // Its creator was deleted: nobody's.
    expect(can(admin, "views.private.manage", { createdBy: null, visibility: "private" })).toBe(false);
    // A shared view is never private, even to its creator.
    expect(can(admin, "views.private.manage", { createdBy: admin.id, visibility: "shared" })).toBe(false);
  });

  it("leaves shared views to admins", () => {
    expect(can(admin, "views.shared.manage", { createdBy: null, visibility: "shared" })).toBe(true);
    expect(can(agent, "views.shared.manage")).toBe(false);
    expect(can(agent, "views.shared.manage", { createdBy: agent.id, visibility: "shared" })).toBe(false);
  });

  it("keeps requesters, the AI, workflows and API keys away from managing views", () => {
    for (const actor of [requester, aiActor(), workflowActor("wf-1"), apiKey]) {
      for (const action of ["views.private.manage", "views.shared.manage"] as const) {
        expect(can(actor, action)).toBe(false);
        expect(can(actor, action, { createdBy: actor.id, visibility: "private" })).toBe(false);
      }
    }
  });
});

describe("can(): saved reports and wallboards", () => {
  const otherAgent = userActor({ id: "u-agent-2", role: "agent" });
  const apiKey: Actor = { type: "api_key", id: "k-1", role: null, scopes: ["reports:read", "tickets:write"] };

  it("lets any agent or admin make a private report, and only its creator change it", () => {
    for (const actor of [agent, admin]) {
      expect(can(actor, "reports.private.manage")).toBe(true); // a new one
      expect(can(actor, "reports.private.manage", { createdBy: actor.id, visibility: "private" })).toBe(true);
    }
    // Someone else's private report: not even an admin.
    expect(can(otherAgent, "reports.private.manage", { createdBy: agent.id, visibility: "private" })).toBe(false);
    expect(can(admin, "reports.private.manage", { createdBy: agent.id, visibility: "private" })).toBe(false);
    // An unknown creator counts as someone else.
    expect(can(agent, "reports.private.manage", { createdBy: null })).toBe(false);
  });

  it("never treats a shared report as private, even for its creator", () => {
    expect(can(agent, "reports.private.manage", { createdBy: agent.id, visibility: "shared" })).toBe(false);
    expect(can(admin, "reports.private.manage", { createdBy: admin.id, visibility: "shared" })).toBe(false);
  });

  it("leaves shared reports and wallboards to admins", () => {
    expect(can(admin, "reports.shared.manage", { createdBy: agent.id, visibility: "shared" })).toBe(true);
    expect(can(admin, "wallboards.manage")).toBe(true);
    expect(can(agent, "reports.shared.manage")).toBe(false);
    expect(can(agent, "reports.shared.manage", { createdBy: agent.id, visibility: "shared" })).toBe(false);
    expect(can(agent, "wallboards.manage")).toBe(false);
  });

  it("lets agents and admins view wallboards", () => {
    expect(can(agent, "wallboard.read", { wallboardId: "wb-1" })).toBe(true);
    expect(can(admin, "wallboard.read", { wallboardId: "wb-1" })).toBe(true);
  });

  it("keeps requesters, the AI, workflows and API keys away from all of it", () => {
    const actions = ["reports.private.manage", "reports.shared.manage", "wallboards.manage", "wallboard.read"] as const;
    for (const actor of [requester, aiActor(), workflowActor("wf-1"), apiKey]) {
      for (const action of actions) {
        expect(can(actor, action)).toBe(false);
        expect(can(actor, action, { createdBy: actor.id, visibility: "private" })).toBe(false);
      }
    }
  });

  it("the system may manage any of it (setup, seeds)", () => {
    expect(can(systemActor(), "reports.private.manage", { createdBy: agent.id, visibility: "private" })).toBe(true);
    expect(can(systemActor(), "reports.shared.manage")).toBe(true);
  });
});

describe("can(): the wallboard actor", () => {
  const board = wallboardActor("wb-1");

  it("may read its own wallboard", () => {
    expect(can(board, "wallboard.read", { wallboardId: "wb-1" })).toBe(true);
  });

  it("may not read another wallboard, or one it can't name", () => {
    expect(can(board, "wallboard.read", { wallboardId: "wb-2" })).toBe(false);
    expect(can(board, "wallboard.read")).toBe(false);
    expect(can(board, "wallboard.read", { wallboardId: null })).toBe(false);
  });

  it("may do nothing else at all", () => {
    for (const action of ACTIONS) {
      if (action === "wallboard.read") continue;
      expect(can(board, action)).toBe(false);
      expect(can(board, action, { wallboardId: "wb-1", createdBy: "wb-1", requesterId: "wb-1" })).toBe(false);
    }
    expect(() => assertCan(board, "reports.read")).toThrow(Forbidden);
  });
});

describe("can(): HR runbooks", () => {
  const key: Actor = { type: "api_key", id: "k1", role: null, scopes: ["tickets:read", "tickets:write", "kb:read", "reports:read"] };
  const mcp: Actor = { ...key, type: "mcp", id: "t1" };
  const rows = [
    // action, admin, agent, requester, ai, workflow, api key, mcp
    ["runbook.start", true, true, false, false, false, false, false],
    ["runbook.update", true, true, false, false, false, false, false],
    ["runbook_template.manage", true, false, false, false, false, false, false],
    ["runbook_intake.manage", true, false, false, false, false, false, false],
  ] as const;

  for (const [action, ...expected] of rows) {
    it(`${action}: ${["admin", "agent", "requester", "ai", "workflow", "api key", "mcp"].filter((_, i) => expected[i]).join(", ") || "nobody"}`, () => {
      const actors = [admin, agent, requester, aiActor(), workflowActor("wf-1"), key, mcp];
      expect(actors.map((a) => can(a, action, { requesterId: "u-req" }))).toEqual(expected);
      expect(can(systemActor(), action)).toBe(true);
      expect(can(wallboardActor("wb-1"), action)).toBe(false);
    });
  }
});

// Spec v1.3 section 9: who may merge, unmerge, split, clone and link tickets.
describe("can(): merge, split, clone and links", () => {
  const MERGE_ACTIONS = ["ticket.merge", "ticket.unmerge", "ticket.split", "ticket.clone", "ticket.link"] as const;
  const key = (scopes: Actor["scopes"]): Actor => ({ type: "api_key", id: "k-merge", role: null, scopes });
  const mcp = (scopes: Actor["scopes"]): Actor => ({ type: "mcp", id: "t-merge", role: null, scopes });

  it("lets admins and agents do all of them", () => {
    for (const action of MERGE_ACTIONS) {
      expect(can(admin, action)).toBe(true);
      // Unmerge: any agent who can see both tickets (spec 15.3); visibility is checked by the service.
      expect(can(agent, action)).toBe(true);
    }
  });

  it("never lets the AI or a workflow do any of them (Rule 8)", () => {
    for (const action of MERGE_ACTIONS) {
      expect(can(aiActor(), action)).toBe(false);
      expect(can(workflowActor("wf-1"), action)).toBe(false);
    }
  });

  it("never lets a requester do any of them, even on their own ticket", () => {
    for (const action of MERGE_ACTIONS) {
      expect(can(requester, action)).toBe(false);
      expect(can(requester, action, { requesterId: "u-req" })).toBe(false);
    }
  });

  it("gives API keys split, clone and link with tickets:write, and merge only with tickets:merge", () => {
    const write = key(["tickets:read", "tickets:write"]);
    expect(can(write, "ticket.split")).toBe(true);
    expect(can(write, "ticket.clone")).toBe(true);
    expect(can(write, "ticket.link")).toBe(true);
    // A key with tickets:write can't merge by accident (spec 15.5).
    expect(can(write, "ticket.merge")).toBe(false);
    expect(can(write, "ticket.unmerge")).toBe(false);

    const merge = key(["tickets:merge"]);
    expect(can(merge, "ticket.merge")).toBe(true);
    expect(can(merge, "ticket.unmerge")).toBe(true);
    // tickets:merge is about merging only.
    expect(can(merge, "ticket.split")).toBe(false);
    expect(can(merge, "ticket.clone")).toBe(false);
    expect(can(merge, "ticket.link")).toBe(false);
    expect(can(merge, "ticket.update")).toBe(false);

    expect(can(key(["tickets:read"]), "ticket.link")).toBe(false);
  });

  it("lets MCP clients clone and link but never merge, unmerge or split, whatever their scopes", () => {
    const all = mcp(["tickets:read", "tickets:write", "tickets:merge", "kb:read", "reports:read"]);
    // They may only propose these (an actions row a person approves).
    expect(can(all, "ticket.merge")).toBe(false);
    expect(can(all, "ticket.unmerge")).toBe(false);
    expect(can(all, "ticket.split")).toBe(false);
    expect(can(all, "ticket.clone")).toBe(true);
    expect(can(all, "ticket.link")).toBe(true);
    expect(can(mcp(["tickets:read"]), "ticket.link")).toBe(false);
  });

  it("lets people, not the AI or workflows, change who is copied on replies", () => {
    expect(can(admin, "ticket.recipients")).toBe(true);
    expect(can(agent, "ticket.recipients")).toBe(true);
    expect(can(key(["tickets:write"]), "ticket.recipients")).toBe(true);
    expect(can(key(["tickets:read"]), "ticket.recipients")).toBe(false);
    expect(can(key(["tickets:merge"]), "ticket.recipients")).toBe(false);
    // Rule 8: an email could otherwise talk the AI into copying an outsider.
    expect(can(aiActor(), "ticket.recipients")).toBe(false);
    expect(can(workflowActor("wf-1"), "ticket.recipients")).toBe(false);
    expect(can(requester, "ticket.recipients", { requesterId: "u-req" })).toBe(false);
  });

  it("shows presence to people only, never to keys, the AI or workflows", () => {
    expect(can(admin, "ticket.presence")).toBe(true);
    expect(can(agent, "ticket.presence")).toBe(true);
    expect(can(requester, "ticket.presence", { requesterId: "u-req" })).toBe(false);
    expect(can(key(["tickets:read", "tickets:write"]), "ticket.presence")).toBe(false);
    expect(can(aiActor(), "ticket.presence")).toBe(false);
    expect(can(workflowActor("wf-1"), "ticket.presence")).toBe(false);
  });

  it("lets people use canned responses; only owners keep personal ones and only admins shared ones", () => {
    expect(can(agent, "canned.use")).toBe(true);
    expect(can(admin, "canned.use")).toBe(true);
    expect(can(aiActor(), "canned.use")).toBe(false);
    expect(can(key(["tickets:read", "tickets:write"]), "canned.use")).toBe(false);
    // Personal: the owner, or anyone making a new one of their own.
    expect(can(agent, "canned.personal.manage")).toBe(true);
    expect(can(agent, "canned.personal.manage", { createdBy: "u-agent" })).toBe(true);
    expect(can(agent, "canned.personal.manage", { createdBy: "u-other" })).toBe(false);
    // Admins don't get someone else's personal responses either.
    expect(can(admin, "canned.personal.manage", { createdBy: "u-agent" })).toBe(false);
    expect(can(workflowActor("wf-1"), "canned.personal.manage")).toBe(false);
    // Shared: admins only.
    expect(can(admin, "canned.shared.manage")).toBe(true);
    expect(can(agent, "canned.shared.manage")).toBe(false);
  });

  it("assertCan throws Forbidden for a denied merge", () => {
    expect(() => assertCan(aiActor(), "ticket.merge")).toThrow(Forbidden);
    expect(() => assertCan(key(["tickets:write"]), "ticket.merge")).toThrow(Forbidden);
    expect(() => assertCan(agent, "ticket.merge")).not.toThrow();
  });
});
