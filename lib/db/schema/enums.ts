// Allowed values for status-like columns.
//
// They live in one file so the database schema, zod validation, the UI and
// reports all use the same lists. Columns store plain text (not Postgres enum
// types) so adding a value later is a code change, not a tricky migration.

export const USER_ROLES = ["admin", "agent", "requester"] as const;

export const TICKET_STATUSES = ["new", "open", "pending", "resolved", "closed"] as const;
export const TICKET_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const AI_STATES = ["none", "pending", "running", "done", "failed", "skipped"] as const;
export const RESOLVED_BY = ["agent", "ai"] as const;

export const CHANNELS = ["email", "teams", "slack"] as const;
export const MESSAGE_DIRECTIONS = ["in", "out"] as const;
export const MESSAGE_VISIBILITIES = ["public", "internal"] as const;
export const MESSAGE_AUTHOR_TYPES = ["requester", "agent", "ai", "system"] as const;

// Same values as Actor.type (lib/auth/actor.ts) so every surface shows on the timeline.
export const EVENT_ACTOR_TYPES = ["user", "api_key", "mcp", "workflow", "ai", "system", "wallboard"] as const;

export const TICKET_EVENT_TYPES = [
  "created",
  "status_changed",
  "assigned",
  "field_changed",
  "custom_field_changed",
  "tag_added",
  "tag_removed",
  "message_added",
  "ai_step",
  "workflow_ran",
  "action_proposed",
  "sla_applied",
  "sla_warning",
  "sla_breached",
  "sla_met",
  "sla_paused",
  "sla_resumed",
  "resolved",
  "reopened",
  "collaborator_added",
  "collaborator_removed",
] as const;

export const ADMIN_EVENT_ENTITIES = [
  "settings",
  "field",
  "workflow",
  "user",
  "sla_policy",
  "calendar",
  "api_key",
  "report",
  "dashboard",
  "wallboard",
  "view",
  "team",
] as const;

export const TEAM_ROLES = ["member", "lead"] as const;

export const FIELD_ENTITIES = ["ticket", "user"] as const;
export const FIELD_TYPES = [
  "text",
  "paragraph",
  "number",
  "decimal",
  "checkbox",
  "date",
  "dropdown",
  "multiselect",
  "url",
  "agent", // reference to a user
] as const;

export const AI_RUN_STATUSES = ["ok", "error", "skipped"] as const;

export const ACTION_PROPOSERS = ["ai", "agent"] as const;
export const ACTION_STATUSES = ["proposed", "approved", "rejected", "executed", "failed"] as const;
export const ACTION_TYPES = ["send_kb_article"] as const;

export const WORKFLOW_TRIGGERS = [
  "ticket.created",
  "ticket.updated",
  "field.changed",
  "reply.received",
  "sla.warning",
  "sla.breached",
] as const;

export const JOB_STATUSES = ["pending", "running", "done", "failed"] as const;

export const NOTIFICATION_TYPES = [
  "assigned",
  "requester_replied",
  "sla_warning",
  "sla_breached",
  "collaborator_added",
] as const;

// Saved reports and dashboards: private to their creator, or shared with everyone by an admin.
export const ITEM_VISIBILITIES = ["private", "shared"] as const;
export const DASHBOARD_TILE_SIZES = ["third", "half", "full"] as const;
