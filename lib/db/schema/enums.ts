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
  // HR Runbooks (v1.2)
  "runbook_started",
  "runbook_completed",
  "runbook_cancelled",
  "runbook_anchor_changed",
  "task_unblocked",
  "task_overdue",
  "task_link_sent",
  "task_link_used",
  "approval_requested",
  "approval_decided",
  // Ticket links (parent_of now; merge, split and clone in v1.3)
  "link_added",
  "link_removed",
  // Merge, split and clone (v1.3)
  "merged",
  "merged_into",
  "unmerged",
  "split",
  "cloned",
  "recipient_added",
  "recipient_removed",
  // Someone approved, dismissed or linked instead of a suggested change (actions row)
  "action_decided",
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
  "runbook_template",
  "runbook_intake_link",
  "reporting_access",
  "canned_response",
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
export const ACTION_TYPES = ["send_kb_article", "approval", "merge_tickets", "split_ticket", "link_tickets"] as const;

export const WORKFLOW_TRIGGERS = [
  "ticket.created",
  "ticket.updated",
  "field.changed",
  "reply.received",
  "sla.warning",
  "sla.breached",
  "runbook.started",
  "runbook.task_completed",
  "runbook.task_overdue",
  "runbook.ready",
  "runbook.at_risk",
  "runbook.completed",
  "ticket.merged",
] as const;

export const JOB_STATUSES = ["pending", "running", "done", "failed"] as const;

export const NOTIFICATION_TYPES = [
  "assigned",
  "requester_replied",
  "sla_warning",
  "sla_breached",
  "collaborator_added",
  "runbook_task",
  "runbook_task_overdue",
  "runbook_at_risk",
  "ticket_merged",
] as const;

// Saved reports and dashboards: private to their creator, or shared with everyone by an admin.
export const ITEM_VISIBILITIES = ["private", "shared"] as const;
export const DASHBOARD_TILE_SIZES = ["third", "half", "full"] as const;

// How a ticket came to exist. Filterable and reportable (Rule 7).
export const TICKET_ORIGINS = ["email", "agent", "api", "split", "clone", "runbook", "intake_form"] as const;

// Typed relationships between two tickets (ticket_links.type). A code
// constant, so adding a type is not a migration. parent_of links a runbook
// to its tasks; the rest arrive with merge, split and clone (v1.3).
// Why someone is on a ticket's extra reply list (ticket_recipients).
export const TICKET_RECIPIENT_REASONS = ["merge", "agent"] as const;

// What someone with a ticket open is doing (ticket_presence.state).
export const PRESENCE_STATES = ["viewing", "replying", "noting"] as const;

export const TICKET_LINK_TYPES = ["parent_of", "merged_into", "split_from", "cloned_from", "duplicate_of", "related"] as const;

// HR Runbooks (v1.2).
export const RUNBOOK_KINDS = ["onboarding", "offboarding"] as const;
export const RUNBOOK_STATES = ["requested", "active", "complete", "cancelled"] as const;
export const RUNBOOK_OWNER_KINDS = ["department", "agent", "stakeholder"] as const;
export const RUNBOOK_STAKEHOLDER_ROLES = ["hr", "manager", "facilities", "finance"] as const;

// Canned responses: who sees one, and where it can be inserted.
export const CANNED_SCOPES = ["everyone", "team", "personal"] as const;
export const CANNED_USE_FOR = ["reply", "note", "both"] as const;
