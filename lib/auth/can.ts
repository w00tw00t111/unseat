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
  "attachment.read", // open a file on a ticket (staff only, never requesters)
  "attachment.upload", // upload a file to send with a reply or note
  "kb.read",
  "kb.write",
  "fields.read",
  "fields.manage",
  "reports.read",
  "reports.private.manage", // a saved report or dashboard only its creator sees
  "reports.shared.manage", // one the whole team sees
  "views.private.manage", // a saved ticket view only its creator sees
  "views.shared.manage", // a saved ticket view the whole team sees
  "wallboards.manage",
  "wallboard.read", // view a wallboard (a TV screen showing live numbers)
  "settings.manage",
  "users.manage",
  "teams.manage", // create, rename, move and archive teams; who is in them (admins)
  "workflows.manage",
  "sla.manage",
  "actions.approve", // approve a proposed privileged action (Rule 8)
  "runbook.start", // start an onboarding or offboarding runbook (or a requested one)
  "runbook.update", // change a runbook's key date, cancel it
  "runbook_template.manage", // create, edit, archive runbook templates (admins)
  "runbook_intake.manage", // create and revoke HR intake form links (admins)
  "ticket.merge", // merge tickets into one (v1.3)
  "ticket.unmerge", // undo a merge; any agent who can see both tickets
  "ticket.split", // move messages or an excerpt into a new ticket
  "ticket.clone", // start a new ticket with the same details
  "ticket.link", // add or remove related / duplicate-of links
  // Add or remove extra reply recipients. Separate from ticket.update because
  // it decides who receives every later reply: AI and workflows never get it,
  // so injected text in an email can't add an outside address (Rule 8).
  "ticket.recipients",
  // Say you have a ticket open or are writing on it, and see who else is
  // (presence). Only people: an API key or the AI never "has a ticket open".
  "ticket.presence",
  // Canned responses: see and insert the ones meant for you, and keep your
  // own personal ones (people only, like presence).
  "canned.use",
  // Your own personal canned responses (owner only, admins included).
  "canned.personal.manage",
  // Canned responses for everyone or a department (admins).
  "canned.shared.manage",
] as const;
export type Action = (typeof ACTIONS)[number];

/** Optional details about the thing being acted on. */
export type Resource = {
  /** For tickets: who requested it, so requesters can only see their own. */
  requesterId?: string | null;
  /** For saved reports and views: who made it. Leave out when creating a new one. */
  createdBy?: string | null;
  /** For saved reports and views: private (its creator only) or shared (the team). */
  visibility?: "private" | "shared";
  /** For wallboard.read: which wallboard is being shown. */
  wallboardId?: string | null;
};

// Agents work tickets, write KB, and view reports. Admins do everything.
const AGENT_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  "ticket.read",
  "ticket.create",
  "ticket.update",
  "ticket.reply",
  "ticket.note",
  "attachment.read",
  "attachment.upload",
  "kb.read",
  "kb.write",
  "fields.read",
  "reports.read",
  "wallboard.read",
  "actions.approve",
  "runbook.start",
  "runbook.update",
  "ticket.merge",
  "ticket.unmerge",
  "ticket.split",
  "ticket.clone",
  "ticket.link",
  "ticket.recipients",
  "ticket.presence",
  "canned.use",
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
  "tickets:read": ["ticket.read", "fields.read", "attachment.read"],
  "tickets:write": ["ticket.create", "ticket.update", "ticket.reply", "ticket.note", "attachment.upload", "ticket.split", "ticket.clone", "ticket.link", "ticket.recipients"],
  "tickets:merge": ["ticket.merge", "ticket.unmerge"],
  "kb:read": ["kb.read"],
  "reports:read": ["reports.read"],
};

// Changes an MCP client can only propose for a person to approve.
const MCP_PROPOSE_ONLY: ReadonlySet<Action> = new Set<Action>(["ticket.merge", "ticket.unmerge", "ticket.split"]);

/**
 * A private saved report or ticket view is its creator's alone: any agent or
 * admin may make one, but only the person who made it may see, change or
 * delete it (admins included; they manage shared items instead). A shared
 * item never counts, and neither does one whose creator was deleted
 * (createdBy null).
 */
function managesOwnPrivateItem(actor: Actor, resource: Resource): boolean {
  if (actor.type !== "user" || (actor.role !== "agent" && actor.role !== "admin") || !actor.id) return false;
  if (resource.visibility === "shared") return false;
  // No createdBy: making a new one, which is always theirs.
  return resource.createdBy === undefined || resource.createdBy === actor.id;
}

export function can(actor: Actor, action: Action, resource: Resource = {}): boolean {
  // Ownership rules come before the role shortcuts below ("admins do
  // everything" doesn't extend to someone else's private report).
  if ((action === "reports.private.manage" || action === "views.private.manage" || action === "canned.personal.manage") && actor.type !== "system") {
    return managesOwnPrivateItem(actor, resource);
  }

  switch (actor.type) {
    case "system":
      // Setup, the sweep and email intake run as the system.
      return true;
    case "ai":
      return AI_ACTIONS.has(action);
    case "workflow":
      return WORKFLOW_ACTIONS.has(action);
    case "wallboard":
      // A wallboard link shows one board and nothing else.
      return action === "wallboard.read" && !!actor.id && resource.wallboardId === actor.id;
    case "mcp":
      // Rule 8: an MCP client may propose a merge or split (an actions row)
      // but never run one, whatever its scopes.
      if (MCP_PROPOSE_ONLY.has(action)) return false;
      return actor.scopes.some((scope) => SCOPE_ACTIONS[scope].includes(action));
    case "api_key":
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
