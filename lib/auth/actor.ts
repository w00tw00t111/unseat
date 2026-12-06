// Who is doing something.
//
// Services take an Actor, never a request or a cookie. Today actors come from
// signed-in sessions, workflows, the AI pipeline, wallboard links and the
// system itself. In v1.5
// API keys and MCP tokens become actors too, without touching any service.

export const ACTOR_TYPES = ["user", "api_key", "mcp", "workflow", "ai", "system", "wallboard"] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

export const ROLES = ["admin", "agent", "requester"] as const;
export type Role = (typeof ROLES)[number];

/** Scopes carried by API keys and MCP tokens (v1.5). */
// tickets:merge is separate from tickets:write so a key can't merge by accident.
export const SCOPES = ["tickets:read", "tickets:write", "tickets:merge", "kb:read", "reports:read"] as const;
export type Scope = (typeof SCOPES)[number];

export type Actor = {
  type: ActorType;
  /** User id, API key id, workflow id, etc. Null for the system and AI. */
  id: string | null;
  /** Only user-like actors have a role. */
  role: Role | null;
  scopes: Scope[];
};

// Small helpers so call sites read clearly: systemActor(), aiActor(), ...

export function systemActor(): Actor {
  return { type: "system", id: null, role: null, scopes: [] };
}

export function aiActor(): Actor {
  return { type: "ai", id: null, role: null, scopes: [] };
}

export function workflowActor(workflowId: string): Actor {
  return { type: "workflow", id: workflowId, role: null, scopes: [] };
}

/**
 * A wallboard screen (a TV in the office) showing live numbers through its
 * secret link. It may only read its own wallboard: no tickets, no settings,
 * and it never counts as a signed-in agent or admin.
 */
export function wallboardActor(wallboardId: string): Actor {
  return { type: "wallboard", id: wallboardId, role: null, scopes: [] };
}

export function userActor(user: { id: string; role: Role }): Actor {
  return { type: "user", id: user.id, role: user.role, scopes: [] };
}
