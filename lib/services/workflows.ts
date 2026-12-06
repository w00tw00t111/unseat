// Workflow service: the admin's When / If / Then rules (prod Section 13).
//
// - Rules are validated with the same schemas the engine runs
//   (lib/workflows/rule.ts and conditions.ts), so a rule that saves is a rule
//   the engine understands.
// - Every change is recorded in admin_events, with the old rule kept on
//   update and delete.
// - Deleting a rule removes it and its run log; the ticket timelines keep
//   their "workflow ran" entries (with the rule's name) as history.
// - loadTicketFacts is shared with SLA policies: it turns a ticket into the
//   values conditions compare against.

import "server-only";
import { and, asc, desc, eq, gte, inArray, max, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { workflowActor, type Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb } from "@/lib/db/client";
import { fieldDefinitions, runbooks, ticketEvents, ticketLinks, tickets, users, workflowRuns, workflows } from "@/lib/db/schema";
import { NotFound, ValidationFailed } from "@/lib/errors";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { formatFieldValue, type FieldDefForSchema } from "@/lib/fields/schema";
import { writeAdminEvent } from "@/lib/settings";
import {
  BUILTIN_FIELDS,
  buildFieldCatalog,
  ConditionsSchema,
  evaluateConditions,
  validateConditions,
  type Condition,
  type Conditions,
  type CustomFieldDef,
  type FieldCatalog,
  type FieldChanges,
  type FieldInfo,
  type TicketFacts,
} from "@/lib/workflows/conditions";
import { slaStatusOf } from "@/lib/workflows/sla-status";
import { validateActions, WorkflowRuleSchema, type WorkflowAction, type WorkflowTrigger } from "@/lib/workflows/rule";
import type { TemplateContext } from "@/lib/workflows/template";
import { getSupportSender, type DbOrTx } from "./messages";
import { parseInput } from "./shared";
import { loadTeamNodes } from "./teams";

/**
 * run_ai_step queues an "ai.step" job (lib/ai/step-job.ts). Kept as a
 * switch so the action can be hidden again if AI steps are ever unavailable.
 */
export const AI_STEP_ACTION_AVAILABLE = true;

// ---------------------------------------------------------------------------
// Types and inputs
// ---------------------------------------------------------------------------

export type WorkflowDto = {
  id: string;
  name: string;
  enabled: boolean;
  trigger: WorkflowTrigger;
  conditions: Conditions;
  actions: WorkflowAction[];
  stopProcessing: boolean;
  position: number;
  updatedAt: string;
  /** How many tickets this rule has matched, and when it last did. */
  matchedCount: number;
  lastMatchedAt: string | null;
};

export const GetWorkflowInput = z.object({ id: z.string().uuid() });

export const SaveWorkflowInput = WorkflowRuleSchema.extend({ id: z.string().uuid().optional() });

export const SetWorkflowEnabledInput = z.object({ id: z.string().uuid(), enabled: z.boolean() });

export const ReorderWorkflowsInput = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) });

export const DryRunInput = z.object({ conditions: ConditionsSchema });

/** How many recent tickets a dry run checks (prod Section 13). */
export const DRY_RUN_LIMIT = 50;

export type DryRunResult = {
  checked: number;
  matches: { number: number; subject: string; status: string; createdAt: string }[];
  /** "changed to" needs an update to compare against, so it never matches in a dry run. */
  usesChangedTo: boolean;
};

/** Everything the builder needs to offer fields, values and people. */
export type WorkflowCatalog = {
  /** Fields conditions can use (archived custom fields left out). */
  fields: FieldInfo[];
  /** Custom fields with their real types, for set_field value pickers. */
  customFields: (CustomFieldDef & { type: FieldDefForSchema["type"] })[];
  agents: { id: string; name: string; email: string }[];
  aiStepAvailable: boolean;
};

// ---------------------------------------------------------------------------
// Facts: a ticket as the values conditions compare against
// ---------------------------------------------------------------------------

type FieldDefRow = typeof fieldDefinitions.$inferSelect;

/** Every ticket field definition, archived ones included (old rules still name them). */
async function ticketFieldDefs(db: DbOrTx): Promise<FieldDefRow[]> {
  return db
    .select()
    .from(fieldDefinitions)
    .where(eq(fieldDefinitions.entity, "ticket"))
    .orderBy(asc(fieldDefinitions.position), asc(fieldDefinitions.createdAt));
}

function toCustomDef(row: FieldDefRow): CustomFieldDef & FieldDefForSchema {
  return { key: row.key, label: row.label, type: row.type, options: row.options, archived: row.archivedAt !== null };
}

/** Built-in fields plus every custom ticket field, typed for comparison. */
export async function loadFieldCatalog(db: DbOrTx = getDb()): Promise<FieldCatalog> {
  const [defs, teamNodes] = await Promise.all([ticketFieldDefs(db), loadTeamNodes(db)]);
  return buildFieldCatalog(defs.map(toCustomDef), teamNodes);
}

const requesters = alias(users, "requesters");

/** The columns facts are made from. */
const factColumns = {
  id: tickets.id,
  number: tickets.number,
  subject: tickets.subject,
  status: tickets.status,
  priority: tickets.priority,
  category: tickets.category,
  tags: tickets.tags,
  assigneeId: tickets.assigneeId,
  teamId: tickets.teamId,
  createdVia: tickets.createdVia,
  confidential: tickets.confidential,
  runbookId: tickets.runbookId,
  taskKey: tickets.taskKey,
  dueAt: tickets.dueAt,
  runbookKind: runbooks.kind,
  runbookState: runbooks.state,
  channel: tickets.channel,
  summary: tickets.summary,
  aiState: tickets.aiState,
  resolvedBy: tickets.resolvedBy,
  createdAt: tickets.createdAt,
  updatedAt: tickets.updatedAt,
  firstResponseAt: tickets.firstResponseAt,
  resolvedAt: tickets.resolvedAt,
  firstResponseBreached: tickets.firstResponseBreached,
  resolutionBreached: tickets.resolutionBreached,
  // For the "SLA" pseudo-field (lib/workflows/sla-status.ts).
  firstResponseDueAt: tickets.firstResponseDueAt,
  firstResponseWarnAt: tickets.firstResponseWarnAt,
  resolutionDueAt: tickets.resolutionDueAt,
  resolutionWarnAt: tickets.resolutionWarnAt,
  slaPausedAt: tickets.slaPausedAt,
  custom: tickets.custom,
  requesterEmail: requesters.email,
  requesterName: requesters.name,
  mergedIntoId: tickets.mergedIntoId,
  // "Link types": every active link, whichever end this ticket is on (the
  // same rule as the SQL in lib/workflows/conditions-sql.ts).
  linkTypes: sql<string[]>`array(select distinct ${ticketLinks.type} from ${ticketLinks}
    where (${ticketLinks.sourceId} = ${tickets.id} or ${ticketLinks.targetId} = ${tickets.id}) and ${ticketLinks.removedAt} is null)`,
};

function factsQuery(db: DbOrTx) {
  return db
    .select(factColumns)
    .from(tickets)
    .innerJoin(requesters, eq(requesters.id, tickets.requesterId))
    .leftJoin(runbooks, eq(runbooks.id, tickets.runbookId));
}

type FactRow = Awaited<ReturnType<typeof factsQuery>>[number];

/**
 * One ticket row as condition values. Keys match BUILTIN_FIELDS and
 * "custom.<key>". `now` is when the SLA status is read.
 */
function factValues(row: FactRow, now: Date = new Date()): Record<string, unknown> {
  const values: Record<string, unknown> = {
    subject: row.subject,
    status: row.status,
    priority: row.priority,
    category: row.category,
    tags: row.tags,
    assignee: row.assigneeId,
    team: row.teamId,
    requester_email: row.requesterEmail,
    requester_name: row.requesterName,
    channel: row.channel,
    summary: row.summary,
    ai_state: row.aiState,
    resolved_by: row.resolvedBy,
    created_at: row.createdAt?.toISOString() ?? null,
    updated_at: row.updatedAt?.toISOString() ?? null,
    first_response_at: row.firstResponseAt?.toISOString() ?? null,
    resolved_at: row.resolvedAt?.toISOString() ?? null,
    first_response_breached: row.firstResponseBreached,
    resolution_breached: row.resolutionBreached,
    sla_status: slaStatusOf(row, now),
    runbook_kind: row.runbookKind ?? null,
    runbook_state: row.runbookState ?? null,
    is_runbook_task: row.runbookId !== null && row.taskKey !== null,
    created_via: row.createdVia,
    confidential: row.confidential,
    due_at: row.dueAt?.toISOString() ?? null,
    is_merged: row.mergedIntoId !== null,
    link_type: row.linkTypes ?? [],
  };
  for (const [key, value] of Object.entries(row.custom ?? {})) values[`custom.${key}`] = value;
  return values;
}


/**
 * A ticket's current values, ready for evaluateConditions. Internal (no
 * actor): the engine and the SLA service call it for the ticket they're
 * already working on. Pass a transaction to read inside it.
 */
export async function loadTicketFacts(ticketId: string, db: DbOrTx = getDb()): Promise<TicketFacts> {
  const [[row], catalog] = await Promise.all([factsQuery(db).where(eq(tickets.id, ticketId)), loadFieldCatalog(db)]);
  if (!row) throw new NotFound("Ticket not found");
  return { values: factValues(row), catalog };
}

/**
 * Every ticket's values at one moment, keyed by ticket id. Internal: only the
 * test that checks the SQL conditions against the JS ones uses it.
 */
export async function loadAllTicketFacts(now: Date, db: DbOrTx = getDb()): Promise<Map<string, TicketFacts>> {
  const [rows, catalog] = await Promise.all([factsQuery(db), loadFieldCatalog(db)]);
  return new Map(rows.map((row) => [row.id, { values: factValues(row, now), catalog }]));
}

// ---------------------------------------------------------------------------
// Reading rules
// ---------------------------------------------------------------------------

type WorkflowRow = typeof workflows.$inferSelect;

function toDto(row: WorkflowRow, stats?: { matchedCount: number; lastMatchedAt: Date | null }): WorkflowDto {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    trigger: row.trigger,
    // Stored rules were validated on save; parsing again keeps the types honest.
    conditions: ConditionsSchema.parse(row.conditions),
    actions: row.actions as WorkflowAction[],
    stopProcessing: row.stopProcessing,
    position: row.position,
    updatedAt: row.updatedAt.toISOString(),
    matchedCount: stats?.matchedCount ?? 0,
    lastMatchedAt: stats?.lastMatchedAt?.toISOString() ?? null,
  };
}

async function matchStats(db: DbOrTx, ids: string[]) {
  if (ids.length === 0) return new Map<string, { matchedCount: number; lastMatchedAt: Date | null }>();
  const rows = await db
    .select({ workflowId: workflowRuns.workflowId, matchedCount: sql<number>`count(*)::int`, lastMatchedAt: max(workflowRuns.createdAt) })
    .from(workflowRuns)
    .where(and(inArray(workflowRuns.workflowId, ids), eq(workflowRuns.matched, true)))
    .groupBy(workflowRuns.workflowId);
  return new Map(rows.map((r) => [r.workflowId, { matchedCount: r.matchedCount, lastMatchedAt: r.lastMatchedAt }]));
}

/** All rules in the order they run. */
export async function list(actor: Actor): Promise<WorkflowDto[]> {
  assertCan(actor, "workflows.manage");
  const db = getDb();
  const rows = await db.select().from(workflows).orderBy(asc(workflows.position), asc(workflows.createdAt));
  const stats = await matchStats(db, rows.map((r) => r.id));
  return rows.map((row) => toDto(row, stats.get(row.id)));
}

export async function get(actor: Actor, input: z.input<typeof GetWorkflowInput>): Promise<WorkflowDto> {
  assertCan(actor, "workflows.manage");
  const { id } = parseInput(GetWorkflowInput, input);
  const db = getDb();
  const [row] = await db.select().from(workflows).where(eq(workflows.id, id));
  if (!row) throw new NotFound("Workflow not found");
  return toDto(row, (await matchStats(db, [id])).get(id));
}

export async function catalog(actor: Actor): Promise<WorkflowCatalog> {
  assertCan(actor, "workflows.manage");
  const db = getDb();
  const [defs, teamNodes, agents] = await Promise.all([
    ticketFieldDefs(db),
    loadTeamNodes(db),
    db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(inArray(users.role, ["admin", "agent"]))
      .orderBy(asc(users.name)),
  ]);
  const active = defs.filter((d) => d.archivedAt === null).map(toCustomDef);
  const all = buildFieldCatalog(active, teamNodes);
  return {
    // From the catalog, so the department field carries its options.
    fields: [...BUILTIN_FIELDS.map((f) => all[f.field]), ...active.map((d) => all[`custom.${d.key}`])],
    customFields: active,
    agents,
    aiStepAvailable: AI_STEP_ACTION_AVAILABLE,
  };
}

/** Enabled rules for a trigger, in run order. Internal: the engine's reading list. */
export async function enabledRulesFor(trigger: WorkflowTrigger, db: DbOrTx = getDb()): Promise<WorkflowDto[]> {
  const rows = await db
    .select()
    .from(workflows)
    .where(and(eq(workflows.trigger, trigger), eq(workflows.enabled, true)))
    .orderBy(asc(workflows.position), asc(workflows.createdAt));
  return rows.map((row) => toDto(row));
}

// ---------------------------------------------------------------------------
// Changing rules
// ---------------------------------------------------------------------------

/** Every problem with a rule, keyed like "conditions.all.0" or "actions.1". */
async function ruleIssues(db: DbOrTx, rule: z.infer<typeof WorkflowRuleSchema>): Promise<Record<string, string>> {
  const [rawDefs, teamNodes] = await Promise.all([ticketFieldDefs(db), loadTeamNodes(db)]);
  const defs = rawDefs.map(toCustomDef);
  const issues: Record<string, string> = {};
  for (const issue of validateConditions(rule.conditions, buildFieldCatalog(defs, teamNodes))) issues[`conditions.${issue.path}`] = issue.message;
  for (const issue of validateActions(rule.actions, defs)) issues[issue.path] = issue.message;
  const active = new Set(teamNodes.filter((t) => !t.archived).map((t) => t.id.toLowerCase()));
  rule.actions.forEach((action, index) => {
    if (action.type === "set_field" && action.field === "team" && typeof action.value === "string" && !active.has(action.value.toLowerCase())) {
      issues[`actions.${index}`] ??= "That department doesn't exist or is archived.";
    }
  });

  const agentIds = rule.actions.flatMap((a) => (a.type === "assign" ? [a.agent_id] : []));
  if (agentIds.length) {
    const staff = await db
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.id, agentIds), inArray(users.role, ["admin", "agent"])));
    const known = new Set(staff.map((s) => s.id));
    rule.actions.forEach((action, index) => {
      if (action.type === "assign" && !known.has(action.agent_id)) issues[`actions.${index}`] = "That person isn't an agent or admin.";
    });
  }
  if (!AI_STEP_ACTION_AVAILABLE) {
    rule.actions.forEach((action, index) => {
      if (action.type === "run_ai_step") issues[`actions.${index}`] = "AI steps in workflows aren't available yet.";
    });
  }
  return issues;
}

/** The parts of a rule worth keeping in the audit log. */
function auditShape(row: WorkflowRow) {
  return {
    name: row.name,
    enabled: row.enabled,
    trigger: row.trigger,
    conditions: row.conditions,
    actions: row.actions,
    stopProcessing: row.stopProcessing,
    position: row.position,
  };
}

/** Creates a rule (it runs last) or updates one in place. */
export async function save(actor: Actor, input: z.input<typeof SaveWorkflowInput>): Promise<WorkflowDto> {
  assertCan(actor, "workflows.manage");
  const { id, ...rule } = parseInput(SaveWorkflowInput, input);
  const db = getDb();
  const issues = await ruleIssues(db, rule);
  if (Object.keys(issues).length) throw new ValidationFailed(issues);

  const values = {
    name: rule.name,
    enabled: rule.enabled,
    trigger: rule.trigger,
    conditions: rule.conditions,
    actions: rule.actions,
    stopProcessing: rule.stopProcessing,
  };

  return db.transaction(async (tx) => {
    if (id) {
      const [before] = await tx.select().from(workflows).where(eq(workflows.id, id)).for("update");
      if (!before) throw new NotFound("Workflow not found");
      const [row] = await tx.update(workflows).set({ ...values, updatedAt: new Date() }).where(eq(workflows.id, id)).returning();
      await writeAdminEvent(tx, actor, {
        type: "workflow_updated",
        entity: "workflow",
        entityId: id,
        oldValue: auditShape(before),
        newValue: auditShape(row),
      });
      return toDto(row, (await matchStats(tx, [id])).get(id));
    }
    // New rules go last, so existing behaviour doesn't change under people's feet.
    const [{ last }] = await tx.select({ last: max(workflows.position) }).from(workflows);
    const [row] = await tx
      .insert(workflows)
      .values({ ...values, position: (last ?? -1) + 1 })
      .returning();
    await writeAdminEvent(tx, actor, { type: "workflow_created", entity: "workflow", entityId: row.id, newValue: auditShape(row) });
    return toDto(row);
  });
}

export async function setEnabled(actor: Actor, input: z.input<typeof SetWorkflowEnabledInput>): Promise<WorkflowDto> {
  assertCan(actor, "workflows.manage");
  const { id, enabled } = parseInput(SetWorkflowEnabledInput, input);
  return getDb().transaction(async (tx) => {
    const [before] = await tx.select().from(workflows).where(eq(workflows.id, id)).for("update");
    if (!before) throw new NotFound("Workflow not found");
    if (before.enabled === enabled) return toDto(before, (await matchStats(tx, [id])).get(id));
    const [row] = await tx.update(workflows).set({ enabled, updatedAt: new Date() }).where(eq(workflows.id, id)).returning();
    await writeAdminEvent(tx, actor, {
      type: enabled ? "workflow_enabled" : "workflow_disabled",
      entity: "workflow",
      entityId: id,
      meta: { name: row.name },
    });
    return toDto(row, (await matchStats(tx, [id])).get(id));
  });
}

/** Sets the run order: the given ids run first, in that order. */
export async function reorder(actor: Actor, input: z.input<typeof ReorderWorkflowsInput>): Promise<WorkflowDto[]> {
  assertCan(actor, "workflows.manage");
  const { ids } = parseInput(ReorderWorkflowsInput, input);
  if (new Set(ids).size !== ids.length) throw new ValidationFailed({ ids: "A rule is listed twice" });
  const db = getDb();
  await db.transaction(async (tx) => {
    const rows = await tx.select().from(workflows).orderBy(asc(workflows.position), asc(workflows.createdAt)).for("update");
    const known = new Set(rows.map((r) => r.id));
    if (ids.some((id) => !known.has(id))) throw new NotFound("Workflow not found");
    // Rules not listed keep their relative order, after the listed ones.
    const order = [...ids, ...rows.map((r) => r.id).filter((id) => !ids.includes(id))];
    for (const [position, id] of order.entries()) {
      await tx.update(workflows).set({ position, updatedAt: new Date() }).where(eq(workflows.id, id));
    }
    await writeAdminEvent(tx, actor, {
      type: "workflows_reordered",
      entity: "workflow",
      oldValue: rows.map((r) => r.name),
      newValue: order.map((id) => rows.find((r) => r.id === id)!.name),
    });
  });
  return list(actor);
}

export async function remove(actor: Actor, input: z.input<typeof GetWorkflowInput>): Promise<void> {
  assertCan(actor, "workflows.manage");
  const { id } = parseInput(GetWorkflowInput, input);
  await getDb().transaction(async (tx) => {
    const [before] = await tx.select().from(workflows).where(eq(workflows.id, id)).for("update");
    if (!before) throw new NotFound("Workflow not found");
    await tx.delete(workflows).where(eq(workflows.id, id));
    await writeAdminEvent(tx, actor, { type: "workflow_deleted", entity: "workflow", entityId: id, oldValue: auditShape(before) });
  });
}

// ---------------------------------------------------------------------------
// Dry run
// ---------------------------------------------------------------------------

/** Which of the last 50 tickets these conditions would have matched. Changes nothing. */
export async function dryRun(actor: Actor, input: z.input<typeof DryRunInput>): Promise<DryRunResult> {
  assertCan(actor, "workflows.manage");
  const { conditions } = parseInput(DryRunInput, input);
  const db = getDb();
  const [rows, fieldCatalog] = await Promise.all([
    factsQuery(db).orderBy(desc(tickets.createdAt)).limit(DRY_RUN_LIMIT),
    loadFieldCatalog(db),
  ]);
  const issues = validateConditions(conditions, fieldCatalog);
  if (issues.length) throw new ValidationFailed(Object.fromEntries(issues.map((i) => [`conditions.${i.path}`, i.message])));

  const matches = rows
    .filter((row) => evaluateConditions(conditions, { values: factValues(row), catalog: fieldCatalog }))
    .map((row) => ({ number: row.number, subject: row.subject, status: row.status, createdAt: row.createdAt.toISOString() }));
  const usesChangedTo = JSON.stringify(conditions).includes('"changed_to"');
  return { checked: rows.length, matches, usesChangedTo };
}

// ---------------------------------------------------------------------------
// Engine support (internal: no actor). The engine in lib/workflows/engine.ts
// decides what to do; these do the reading and writing.
// ---------------------------------------------------------------------------

/** True when the ticket was merged into another one (the engine runs no rules on it). */
export async function isMergedTicket(ticketId: string, db: DbOrTx = getDb()): Promise<boolean> {
  const [row] = await db.select({ mergedIntoId: tickets.mergedIntoId }).from(tickets).where(eq(tickets.id, ticketId));
  return Boolean(row?.mergedIntoId);
}

/** What actions need about the ticket: its number, tags, and placeholder values. */
export async function loadRunContext(ticketId: string, db: DbOrTx = getDb()): Promise<{ number: number; tags: string[]; template: TemplateContext }> {
  const [[row], defs, support] = await Promise.all([
    factsQuery(db).where(eq(tickets.id, ticketId)),
    ticketFieldDefs(db),
    getSupportSender(db),
  ]);
  if (!row) throw new NotFound("Ticket not found");
  const custom: Record<string, string> = {};
  for (const def of defs) custom[def.key] = formatFieldValue(toCustomDef(def), row.custom?.[def.key]);
  return {
    number: row.number,
    tags: row.tags,
    template: {
      ticket: { number: row.number, subject: row.subject, status: row.status, priority: row.priority, category: row.category },
      requester: { name: row.requesterName, email: row.requesterEmail },
      helpdesk: { name: support.name },
      custom,
    },
  };
}

export type RunClaim = {
  workflowId: string;
  ticketId: string;
  trigger: WorkflowTrigger;
  depth: number;
  matched: boolean;
  /** Same key twice = the same event; the second claim gets nothing (safe to call twice). */
  eventKey: string | null;
};

/** Writes the run row. Returns its id, or null when this event already ran this rule. */
export async function claimRun(db: DbOrTx, claim: RunClaim): Promise<string | null> {
  const [row] = await db
    .insert(workflowRuns)
    .values({
      workflowId: claim.workflowId,
      ticketId: claim.ticketId,
      trigger: claim.trigger,
      depth: claim.depth,
      matched: claim.matched,
      eventKey: claim.eventKey,
    })
    .onConflictDoNothing()
    .returning({ id: workflowRuns.id });
  return row?.id ?? null;
}

export type AppliedAction = { type: WorkflowAction["type"]; ok: boolean; detail?: string; error?: string };

/** Records what a matched rule did, on its run row and in the ticket's timeline. */
export async function finishRun(
  db: DbOrTx,
  run: { id: string; workflowId: string; name: string; ticketId: string; trigger: WorkflowTrigger; depth: number; applied: AppliedAction[] },
): Promise<void> {
  const failed = run.applied.filter((a) => !a.ok);
  await db
    .update(workflowRuns)
    .set({
      actionsApplied: run.applied,
      error: failed.length ? failed.map((a) => `${a.type}: ${a.error}`).join("; ") : null,
      updatedAt: new Date(),
    })
    .where(eq(workflowRuns.id, run.id));
  await writeTicketEvent(db, workflowActor(run.workflowId), {
    ticketId: run.ticketId,
    type: "workflow_ran",
    meta: { workflowId: run.workflowId, name: run.name, trigger: run.trigger, depth: run.depth, actions: run.applied },
  });
}

/** Event types that change a field conditions can see, and how to name that field. */
const FIELD_EVENT_TYPES = ["status_changed", "field_changed", "custom_field_changed", "assigned", "tag_added", "tag_removed"] as const;

/**
 * What changed on a ticket since a moment, rebuilt from its events. Used
 * when a caller (the AI step) knows *that* fields changed but not how.
 */
export async function changesSince(ticketId: string, since: Date, db: DbOrTx = getDb()): Promise<FieldChanges> {
  const rows = await db
    .select({ type: ticketEvents.type, field: ticketEvents.field, oldValue: ticketEvents.oldValue, newValue: ticketEvents.newValue })
    .from(ticketEvents)
    .where(and(eq(ticketEvents.ticketId, ticketId), gte(ticketEvents.createdAt, since), inArray(ticketEvents.type, [...FIELD_EVENT_TYPES])))
    .orderBy(asc(ticketEvents.createdAt));
  const changes: FieldChanges = {};
  const added = new Set<string>();
  const removed = new Set<string>();
  for (const row of rows) {
    if (row.type === "tag_added") added.add(String(row.newValue));
    else if (row.type === "tag_removed") removed.add(String(row.oldValue));
    else {
      const field = row.type === "custom_field_changed" ? `custom.${row.field}` : row.type === "assigned" ? "assignee" : (row.field ?? "");
      if (!field) continue;
      // Earliest "from", latest "to".
      changes[field] = { from: field in changes ? changes[field].from : row.oldValue, to: row.newValue };
    }
  }
  if (added.size || removed.size) {
    const [ticket] = await db.select({ tags: tickets.tags }).from(tickets).where(eq(tickets.id, ticketId));
    const to = ticket?.tags ?? [];
    const from = [...to.filter((t) => !added.has(t)), ...removed];
    changes.tags = { from, to };
  }
  // A field changed and changed back isn't a change.
  for (const [field, change] of Object.entries(changes)) {
    if (JSON.stringify(change.from) === JSON.stringify(change.to)) delete changes[field];
  }
  return changes;
}

// ---------------------------------------------------------------------------
// Sample data (setup's "Add sample tickets and articles")
// ---------------------------------------------------------------------------

const DEMO_RULE_NAME = "Route VPN issues to the network team";

/**
 * One sample rule for the made-up Acme Robotics helpdesk, run once over the
 * sample tickets so the timeline shows a routed ticket straight away. Runs
 * after the sample fields and tickets; safe to call twice.
 */
export async function seedDemoWorkflows(actor: Actor): Promise<{ created: number; routed: number }> {
  assertCan(actor, "workflows.manage");
  const db = getDb();
  const [existing] = await db.select({ id: workflows.id }).from(workflows).where(eq(workflows.name, DEMO_RULE_NAME));
  if (existing) return { created: 0, routed: 0 };

  const hasAppField = (await ticketFieldDefs(db)).some(
    (d) => d.key === "affected_app" && d.archivedAt === null && d.options.some((o) => o.value === "vpn"),
  );
  const vpn: Condition[] = [{ field: "subject", op: "contains", value: "vpn" }];
  if (hasAppField) vpn.push({ field: "custom.affected_app", op: "eq", value: "vpn" });

  const rule = await save(actor, {
    name: DEMO_RULE_NAME,
    trigger: "ticket.created",
    conditions: { any: vpn },
    actions: [
      { type: "set_field", field: "category", value: "Network" },
      { type: "add_tag", tag: "network" },
      { type: "add_note", body: "Routed to the network team: {{requester.name}} reported a VPN problem." },
    ],
  });

  // The sample tickets were created directly, so give the rule its first run.
  // Only on the handful of current sample tickets: the backdated report
  // history (tagged "demo-history") stays as it was, so reports aren't skewed.
  const { runWorkflows } = await import("@/lib/workflows/engine");
  const sample = await db
    .select({ id: tickets.id })
    .from(tickets)
    .where(sql`not ('demo-history' = any(${tickets.tags}))`)
    .orderBy(asc(tickets.createdAt));
  let routed = 0;
  for (const ticket of sample) {
    const facts = await loadTicketFacts(ticket.id, db);
    if (!evaluateConditions(rule.conditions, facts)) continue;
    await runWorkflows({ ticketId: ticket.id, trigger: "ticket.created", depth: 0, eventKey: `seed:${ticket.id}` });
    routed += 1;
  }
  return { created: 1, routed };
}
