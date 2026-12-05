// The one place that decides who may do what.
//
// UI, server actions, route handlers, and (in v1.5) the REST API and MCP server
// all ask can(actor, action, resource). If you need a new permission, add an
// action here and a test in can.test.ts. Never check roles anywhere else.

import type { Actor, Scope } from "./actor";
import { Forbidden } from "@/lib/errors";

export const ACTIONS = [
  "ticket.read",
  "ticket.create",
  "ticket.update", // status, priority, assignee, built-in and custom fields
  "ticket.reply", // public reply to the requester
  "ticket.note", // internal note or AI draft
  "kb.read",
  "kb.write",
  "fields.read",
  "fields.manage",
  "reports.read",
  "settings.manage",
  "users.manage",
  "workflows.manage",
  "sla.manage",
  "actions.approve", // approve a proposed privileged action (Rule 8)
] as const;
export type Action = (typeof ACTIONS)[number];

/** Optional details about the thing being acted on. */
export type Resource = {
  /** For tickets: who requested it, so requesters can only see their own. */
  requesterId?: string | null;
};

// Agents work tickets, write KB, and view reports. Admins do everything.
const AGENT_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  "ticket.read",
  "ticket.create",
  "ticket.update",
  "ticket.reply",
  "ticket.note",
  "kb.read",
  "kb.write",
  "fields.read",
  "reports.read",
  "actions.approve",
]);

// Rule 8: AI never runs privileged actions. It may set ticket fields, write
// drafts and internal notes, and send a reply (the service additionally checks
// the admin's auto-send setting and KB grounding). Nothing else.
const AI_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  "ticket.read",
  "ticket.update",
  "ticket.note",
  "ticket.reply",
  "kb.read",
  "fields.read",
]);

// Workflows act on the ticket that triggered them, like the AI.
const WORKFLOW_ACTIONS = AI_ACTIONS;

// What each API key / MCP scope unlocks (v1.5). Admin actions are never
// reachable through scopes; they need a signed-in admin.
const SCOPE_ACTIONS: Record<Scope, readonly Action[]> = {
  "tickets:read": ["ticket.read", "fields.read"],
  "tickets:write": ["ticket.create", "ticket.update", "ticket.reply", "ticket.note"],
  "kb:read": ["kb.read"],
  "reports:read": ["reports.read"],
};

export function can(actor: Actor, action: Action, resource: Resource = {}): boolean {
  switch (actor.type) {
    case "system":
      // Setup, the sweep and email intake run as the system.
      return true;
    case "ai":
      return AI_ACTIONS.has(action);
    case "workflow":
      return WORKFLOW_ACTIONS.has(action);
    case "api_key":
    case "mcp":
      return actor.scopes.some((scope) => SCOPE_ACTIONS[scope].includes(action));
    case "user":
      if (actor.role === "admin") return true;
      if (actor.role === "agent") return AGENT_ACTIONS.has(action);
      if (actor.role === "requester") {
        // Requesters never sign in at launch, but if one ever becomes an
        // actor they may only read their own tickets.
        return action === "ticket.read" && !!actor.id && resource.requesterId === actor.id;
      }
      return false;
  }
}

/** Same as can(), but throws Forbidden. Use at the top of every service. */
export function assertCan(actor: Actor, action: Action, resource: Resource = {}): void {
  if (!can(actor, action, resource)) {
    throw new Forbidden(`${actor.type} may not ${action}`);
  }
}
