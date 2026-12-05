// Who is doing something.
//
// Services take an Actor, never a request or a cookie. Today actors come from
// signed-in sessions, workflows, the AI pipeline and the system itself. In v1.5
// API keys and MCP tokens become actors too, without touching any service.

export const ACTOR_TYPES = ["user", "api_key", "mcp", "workflow", "ai", "system"] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

export const ROLES = ["admin", "agent", "requester"] as const;
export type Role = (typeof ROLES)[number];

/** Scopes carried by API keys and MCP tokens (v1.5). */
export const SCOPES = ["tickets:read", "tickets:write", "kb:read", "reports:read"] as const;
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

export function userActor(user: { id: string; role: Role }): Actor {
  return { type: "user", id: user.id, role: user.role, scopes: [] };
}
