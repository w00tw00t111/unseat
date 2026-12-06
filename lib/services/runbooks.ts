// HR Runbooks: onboarding and offboarding.
//
// A runbook is a ticket (the "runbook ticket") plus one task ticket per step
// of a template, each linked to it (ticket_links, parent_of). The steps of
// one template version are copied into task tickets when the runbook starts,
// so later template edits never change a running runbook. Each task is due a
// number of business days from one key date: the start date (onboarding) or
// the last working day (offboarding).
//
// What this file does:
// - preview: the dated task list for a template, nothing written
// - start: the runbook ticket, its tasks, links and events, in ONE transaction
// - createRequested: a runbook asked for through the HR intake form, waiting
//   for an agent to review and start it
// - changeAnchor: move the key date; only open tasks move
// - the task lifecycle: a closed task unblocks the tasks waiting on it, and
//   the runbook resolves itself once every task is closed
// - cancel: close every open task and the runbook
//
// Emails, task links and approvals happen afterwards, in a `runbook.event`
// job (lib/runbooks/jobs.ts), queued in the same transaction as the change.
// "runbook.*" workflows are queued the same way.

import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { systemActor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { assertTicketVisible } from "@/lib/auth/ticket-access";
import { getDb } from "@/lib/db/client";
import {
  jobs,
  messages,
  runbookStakeholders,
  runbookTemplateTasks,
  runbookTemplates,
  runbooks,
  teams,
  ticketCollaborators,
  ticketEvents,
  tickets,
  users,
  type RunbookSubject,
} from "@/lib/db/schema";
import { RUNBOOK_KINDS, RUNBOOK_STAKEHOLDER_ROLES, type RUNBOOK_STATES } from "@/lib/db/schema/enums";
import { Conflict, NotFound, ValidationFailed } from "@/lib/errors";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { normalizeAddress } from "@/lib/email/headers";
import { RUNBOOK_EVENT_JOB, runbookEventKey, type RunbookEventJobPayload } from "@/lib/runbooks/jobs";
import { atLocalTime, taskDueAt, type LocalDate } from "@/lib/runbooks/business-days";
import { newlyUnblocked, planTasks, type PlannedTask, type RunbookKind, type RunbookStakeholderRole, type TemplateTask } from "@/lib/runbooks/plan";
import type { BusinessCalendar } from "@/lib/sla/calendar";
// Type only: importing the engine here would load it before the job runner,
// which imports it back (see INBOX_JOB_TYPES in ./intake).
import type { WORKFLOW_RUN_JOB } from "@/lib/workflows/engine";
import type { WorkflowTrigger } from "@/lib/workflows/rule";
import type { DbOrTx, Tx } from "./messages";
import { parseInput } from "./shared";
import { loadSlaConfig, syncSla } from "./sla-engine";
import { defaultTeamId, startingTeamId } from "./ticket-teams";
import { addLinkInTx } from "./ticket-links";

export type RunbookState = (typeof RUNBOOK_STATES)[number];

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

const text = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);
const email = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email("Enter a valid email address"));
const optionalEmail = z
  .string()
  .trim()
  .optional()
  .transform((v) => v || undefined)
  .pipe(z.email("Enter a valid email address").optional());
const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour time, like 15:00");
const localDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date")
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), "Pick a date");

export const RunbookSubjectInput = z.object({
  name: z.string().trim().min(1, "Enter the person's name").max(120),
  title: text(120),
  department: text(120),
  managerName: text(120),
  managerEmail: optionalEmail,
  location: text(120),
  employmentType: text(60),
  personalEmail: optionalEmail,
  equipment: text(2000),
  notes: text(4000),
});

export const StakeholderInput = z.object({
  role: z.enum(RUNBOOK_STAKEHOLDER_ROLES),
  name: text(120),
  email,
});

const stakeholderList = z
  .array(StakeholderInput)
  .max(RUNBOOK_STAKEHOLDER_ROLES.length)
  .default([])
  .refine((list) => new Set(list.map((s) => s.role)).size === list.length, "One person per role");

export const PreviewRunbookInput = z.object({
  kind: z.enum(RUNBOOK_KINDS),
  templateId: z.string().uuid(),
  anchorDate: localDate,
  /** Offboarding: the exact moment access must end... */
  cutoffAt: z.iso.datetime({ offset: true }).optional(),
  /** ...or its time of day on the last day, in the business calendar's zone (what the form sends). */
  cutoffTime: localTime.optional(),
  subject: RunbookSubjectInput,
  stakeholders: stakeholderList,
  /** Defaults to the template's setting. */
  confidential: z.boolean().optional(),
});

export const StartRunbookInput = PreviewRunbookInput.extend({
  /** Start a requested runbook (from the intake form) instead of a new one. */
  requestedNumber: z.number().int().positive().optional(),
  /** Who asked. Defaults to the HR stakeholder, else the agent starting it. */
  requesterEmail: optionalEmail,
  requesterName: text(120),
});

export const CreateRequestedRunbookInput = z.object({
  kind: z.enum(RUNBOOK_KINDS),
  subject: RunbookSubjectInput,
  anchorDate: localDate,
  cutoffAt: z.iso.datetime({ offset: true }).optional(),
  hrContact: z.object({ name: text(120), email }),
  intakeLinkId: z.string().uuid().optional(),
  /** The template the intake link suggests for this kind. */
  templateId: z.string().uuid().optional(),
});

export const RunbookNumberInput = z.object({ number: z.number().int().positive() });

export const ChangeAnchorInput = z.object({
  number: z.number().int().positive(),
  anchorDate: localDate,
  cutoffAt: z.iso.datetime({ offset: true }).optional(),
  cutoffTime: localTime.optional(),
});

export const CancelRunbookInput = z.object({
  number: z.number().int().positive(),
  reason: text(500),
});

// ---------------------------------------------------------------------------
// Outputs
// ---------------------------------------------------------------------------

export type TaskOwnerDto = {
  kind: "department" | "agent" | "stakeholder";
  /** "Service Desk", "Ada Admin", "Manager (Priya Shah)". */
  label: string;
};

export type PreviewTaskDto = {
  key: string;
  title: string;
  dueAt: string;
  dueDate: LocalDate;
  /** Business days from the key date (negative: before). */
  offsetDays: number;
  owner: TaskOwnerDto;
  blocked: boolean;
  /** Titles of the tasks it waits for. */
  waitsFor: string[];
  day1Blocking: boolean;
  isApproval: boolean;
};

export type RunbookPreviewDto = {
  template: { id: string; name: string; version: number };
  kind: RunbookKind;
  confidential: boolean;
  timezone: string;
  tasks: PreviewTaskDto[];
  /** Titles of tasks left out by their conditions. */
  skipped: string[];
  /** Things to fix before starting, or to know (a role with nobody named). */
  warnings: string[];
};

export type RunbookTaskDto = {
  number: number;
  key: string;
  title: string;
  status: string;
  done: boolean;
  blocked: boolean;
  dueAt: string | null;
  overdue: boolean;
  offsetDays: number | null;
  owner: TaskOwnerDto;
  day1Blocking: boolean;
  isApproval: boolean;
};

export type RunbookDto = {
  id: string;
  ticketNumber: number;
  kind: RunbookKind;
  state: RunbookState;
  template: { id: string; name: string; version: number | null } | null;
  subject: RunbookSubject;
  anchorDate: LocalDate;
  cutoffAt: string | null;
  timezone: string | null;
  confidential: boolean;
  stakeholders: { role: RunbookStakeholderRole; name: string | null; email: string }[];
  startedAt: string | null;
  completedAt: string | null;
  fromIntakeForm: boolean;
  progress: { done: number; total: number; overdue: number };
  tasks: RunbookTaskDto[];
};

export type TemplateOptionDto = {
  id: string;
  kind: RunbookKind;
  name: string;
  description: string | null;
  confidentialDefault: boolean;
  version: number;
  taskCount: number;
};

/** Where a ticket sits in a runbook, for the ticket page. */
export type RunbookTaskContextDto = {
  role: "task";
  taskId: string;
  runbookNumber: number;
  runbookState: RunbookState;
  kind: RunbookKind;
  personName: string;
  title: string;
  dueAt: string | null;
  blocked: boolean;
  /** Past its due date and not done (a waiting task isn't overdue yet). */
  overdue: boolean;
  isApproval: boolean;
};
export type RunbookContextDto = { role: "runbook"; runbook: RunbookDto } | RunbookTaskContextDto | null;

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

const KIND_LABEL: Record<RunbookKind, string> = { onboarding: "Onboarding", offboarding: "Offboarding" };
const ROLE_LABEL: Record<RunbookStakeholderRole, string> = { hr: "HR", manager: "Manager", facilities: "Facilities", finance: "Finance" };
const DONE_STATUSES = ["resolved", "closed"] as const;
const isDone = (status: string) => (DONE_STATUSES as readonly string[]).includes(status);

/** The business calendar due dates are counted in: the default SLA policy's. */
async function runbookCalendar(db: DbOrTx): Promise<BusinessCalendar> {
  return (await loadSlaConfig(db)).fallbackCalendar.calendar;
}

/** A template and the tasks of one version (its current one unless given). */
async function loadTemplate(db: DbOrTx, templateId: string, version?: number) {
  const [template] = await db.select().from(runbookTemplates).where(eq(runbookTemplates.id, templateId));
  if (!template) throw new ValidationFailed({ templateId: "Pick a template" });
  const v = version ?? template.version;
  const rows = await db
    .select()
    .from(runbookTemplateTasks)
    .where(and(eq(runbookTemplateTasks.templateId, templateId), eq(runbookTemplateTasks.version, v)))
    .orderBy(asc(runbookTemplateTasks.position), asc(runbookTemplateTasks.key));
  const tasks: TemplateTask[] = rows.map((r) => ({
    key: r.key,
    title: r.title,
    bodyMd: r.bodyMd,
    ownerKind: r.ownerKind,
    ownerTeamId: r.ownerTeamId,
    ownerUserId: r.ownerUserId,
    ownerStakeholderRole: r.ownerStakeholderRole,
    offsetDays: r.offsetDays,
    dueTime: r.dueTime,
    dependsOn: r.dependsOn,
    conditions: r.conditions,
    day1Blocking: r.day1Blocking,
    isApproval: r.isApproval,
    position: r.position,
  }));
  return { template, version: v, tasks };
}

type Owners = {
  defaultTeamId: string | null;
  teams: Map<string, { name: string; archived: boolean }>;
  staff: Map<string, string>;
};

async function loadOwners(db: DbOrTx): Promise<Owners> {
  const [teamRows, staffRows, fallback] = await Promise.all([
    db.select({ id: teams.id, name: teams.name, archivedAt: teams.archivedAt }).from(teams),
    db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.role, ["agent", "admin"])),
    defaultTeamId(db),
  ]);
  return {
    defaultTeamId: fallback,
    teams: new Map(teamRows.map((t) => [t.id, { name: t.name, archived: t.archivedAt !== null }])),
    staff: new Map(staffRows.map((u) => [u.id, u.name])),
  };
}

type ResolvedOwner = { teamId: string | null; assigneeId: string | null; owner: TaskOwnerDto; warning?: string };

/**
 * Who works a task. A department task goes to that department (the default
 * one if it was archived); an agent task to that agent; a stakeholder task
 * stays with the runbook's own department and assignee, who watch it while
 * the stakeholder works it by emailed link.
 */
function resolveOwner(
  task: TemplateTask,
  owners: Owners,
  runbook: { teamId: string | null; assigneeId: string | null },
  stakeholders: readonly { role: RunbookStakeholderRole; name?: string | null; email: string }[],
): ResolvedOwner {
  const teamName = (id: string | null) => (id ? owners.teams.get(id)?.name : undefined) ?? "No department";
  if (task.ownerKind === "agent") {
    const name = task.ownerUserId ? owners.staff.get(task.ownerUserId) : undefined;
    if (name) return { teamId: runbook.teamId, assigneeId: task.ownerUserId, owner: { kind: "agent", label: name } };
    return {
      teamId: runbook.teamId,
      assigneeId: null,
      owner: { kind: "department", label: teamName(runbook.teamId) },
      warning: `"${task.title}" has no agent to go to, so it goes to the runbook's department.`,
    };
  }
  if (task.ownerKind === "stakeholder") {
    const role = task.ownerStakeholderRole ?? "manager";
    const person = stakeholders.find((s) => s.role === role);
    return {
      teamId: runbook.teamId,
      assigneeId: runbook.assigneeId,
      owner: { kind: "stakeholder", label: person ? `${ROLE_LABEL[role]} (${person.name || person.email})` : ROLE_LABEL[role] },
      warning: person ? undefined : `No ${ROLE_LABEL[role].toLowerCase()} contact is named, so "${task.title}" can't be sent to them.`,
    };
  }
  const team = task.ownerTeamId ? owners.teams.get(task.ownerTeamId) : undefined;
  if (task.ownerTeamId && team && !team.archived) {
    return { teamId: task.ownerTeamId, assigneeId: null, owner: { kind: "department", label: team.name } };
  }
  return { teamId: owners.defaultTeamId, assigneeId: null, owner: { kind: "department", label: teamName(owners.defaultTeamId) } };
}

/** The offboarding cut-off as an instant (null for onboarding); a time of day is read in the calendar's zone. */
function cutoffInstant(
  kind: RunbookKind,
  input: { anchorDate: LocalDate; cutoffAt?: string; cutoffTime?: string },
  calendar: BusinessCalendar,
  fallback: Date | null = null,
): Date | null {
  if (kind !== "offboarding") return null;
  if (input.cutoffAt) return new Date(input.cutoffAt);
  if (input.cutoffTime) return atLocalTime(input.anchorDate, input.cutoffTime, calendar);
  if (fallback) return fallback;
  throw new ValidationFailed({ cutoffAt: "Pick when access must end" });
}

async function queueWorkflows(tx: Tx, ticketId: string, trigger: WorkflowTrigger): Promise<void> {
  const eventKey = randomUUID();
  await tx.insert(jobs).values({ type: "workflows.run" satisfies typeof WORKFLOW_RUN_JOB, payload: { ticketId, trigger, eventKey }, idempotencyKey: `workflows:${eventKey}` });
}

async function queueRunbookEvent(tx: Tx, payload: RunbookEventJobPayload): Promise<void> {
  await tx
    .insert(jobs)
    .values({ type: RUNBOOK_EVENT_JOB, payload, idempotencyKey: runbookEventKey(payload) })
    .onConflictDoNothing({ target: jobs.idempotencyKey });
}

/**
 * Set a ticket's status for the runbook (auto-complete, cancel, a task done
 * by link), with the same events tickets.update writes. Unlike an agent's
 * edit, it skips "required to resolve" fields: nobody could fill them here.
 */
async function setStatusInTx(
  tx: Tx,
  actor: Actor,
  ticket: { id: string; status: string },
  to: "resolved" | "closed" | "open",
  meta: Record<string, unknown> = {},
): Promise<void> {
  if (ticket.status === to) return;
  const patch: Partial<typeof tickets.$inferInsert> = { status: to, updatedAt: new Date() };
  await writeTicketEvent(tx, actor, { ticketId: ticket.id, type: "status_changed", field: "status", oldValue: ticket.status, newValue: to, meta });
  if (to === "resolved") {
    patch.resolvedAt = new Date();
    patch.resolvedBy = actor.type === "ai" ? "ai" : "agent";
    await writeTicketEvent(tx, actor, { ticketId: ticket.id, type: "resolved", meta: { ...meta, resolvedBy: patch.resolvedBy } });
  } else if (isDone(ticket.status) && !isDone(to)) {
    patch.resolvedAt = null;
    patch.resolvedBy = null;
    await writeTicketEvent(tx, actor, { ticketId: ticket.id, type: "reopened" });
  }
  await tx.update(tickets).set(patch).where(eq(tickets.id, ticket.id));
  await syncSla(tx, actor, ticket.id);
}

/** The runbook ticket by number, if this actor may see it, with its runbook. */
async function visibleRunbook(db: DbOrTx, actor: Actor, number: number, lock = false) {
  const query = db
    .select({ ticket: tickets, runbook: runbooks })
    .from(tickets)
    .innerJoin(runbooks, eq(runbooks.ticketId, tickets.id))
    .where(eq(tickets.number, number));
  // FOR NO KEY UPDATE: see lib/services/ticket-lock.ts.
  const [row] = lock ? await query.for("no key update") : await query;
  const missing = `Runbook #${number} not found`;
  if (!row) throw new NotFound(missing);
  await assertTicketVisible(actor, row.ticket, db, missing);
  return row;
}

// ---------------------------------------------------------------------------
// Templates (read-only here; admins edit them in /settings/runbooks)
// ---------------------------------------------------------------------------

/** Active templates for /runbooks/new, with how many tasks their current version has. */
export async function activeTemplates(actor: Actor): Promise<TemplateOptionDto[]> {
  assertCan(actor, "runbook.start");
  const db = getDb();
  const rows = await db
    .select({
      id: runbookTemplates.id,
      kind: runbookTemplates.kind,
      name: runbookTemplates.name,
      description: runbookTemplates.description,
      confidentialDefault: runbookTemplates.confidentialDefault,
      version: runbookTemplates.version,
    })
    .from(runbookTemplates)
    .where(isNull(runbookTemplates.archivedAt))
    .orderBy(asc(runbookTemplates.position), asc(runbookTemplates.name));
  if (rows.length === 0) return [];
  // Steps per template version, counted separately: a correlated subquery in
  // sql`` renders its columns unqualified, so both sides read the inner table.
  const counts = await db
    .select({ templateId: runbookTemplateTasks.templateId, version: runbookTemplateTasks.version, count: sql<number>`count(*)::int` })
    .from(runbookTemplateTasks)
    .where(inArray(runbookTemplateTasks.templateId, rows.map((r) => r.id)))
    .groupBy(runbookTemplateTasks.templateId, runbookTemplateTasks.version);
  return rows.map((r) => ({ ...r, taskCount: counts.find((c) => c.templateId === r.id && c.version === r.version)?.count ?? 0 }));
}

/** The zone due dates and cut-off times are read in (the business calendar's), for forms. */
export async function calendarTimeZone(actor: Actor): Promise<string> {
  assertCan(actor, "runbook.start");
  return (await runbookCalendar(getDb())).timezone;
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

async function buildPlan(db: DbOrTx, data: z.infer<typeof PreviewRunbookInput>, runbookOwner: { teamId: string | null; assigneeId: string | null }) {
  const { template, version, tasks: templateTasks } = await loadTemplate(db, data.templateId);
  if (template.archivedAt) throw new ValidationFailed({ templateId: "That template is archived" });
  if (template.kind !== data.kind) throw new ValidationFailed({ templateId: `Pick an ${data.kind} template` });
  if (templateTasks.length === 0) throw new ValidationFailed({ templateId: "That template has no tasks" });
  const calendar = await runbookCalendar(db);
  const cutoffAt = cutoffInstant(data.kind, data, calendar);
  const confidential = data.confidential ?? template.confidentialDefault;
  const { tasks, skipped } = planTasks(templateTasks, {
    kind: data.kind,
    anchorDate: data.anchorDate,
    cutoffAt,
    calendar,
    facts: {
      kind: data.kind,
      confidential,
      employmentType: data.subject.employmentType,
      location: data.subject.location,
      department: data.subject.department,
    },
  });
  const owners = await loadOwners(db);
  const resolved = new Map(tasks.map((t) => [t.key, resolveOwner(t, owners, runbookOwner, data.stakeholders)]));
  return { template, version, tasks, skipped: templateTasks.filter((t) => skipped.includes(t.key)), resolved, cutoffAt, confidential, calendar };
}

/** The dated task list a template would give this person. Nothing is written. */
export async function preview(actor: Actor, input: z.input<typeof PreviewRunbookInput>): Promise<RunbookPreviewDto> {
  assertCan(actor, "runbook.start");
  const data = parseInput(PreviewRunbookInput, input);
  const db = getDb();
  const teamId = await startingTeamId(db, actor.type === "user" ? actor.id : null);
  const plan = await buildPlan(db, data, { teamId, assigneeId: actor.type === "user" ? actor.id : null });
  const titles = new Map(plan.tasks.map((t) => [t.key, t.title]));
  const warnings = [...new Set([...plan.resolved.values()].map((r) => r.warning).filter((w): w is string => Boolean(w)))];
  if (plan.cutoffAt && plan.cutoffAt.getTime() < Date.now()) warnings.push("The cut-off is in the past, so its tasks are due now.");
  return {
    template: { id: plan.template.id, name: plan.template.name, version: plan.version },
    kind: data.kind,
    confidential: plan.confidential,
    timezone: plan.calendar.timezone,
    tasks: plan.tasks.map((t) => ({
      key: t.key,
      title: t.title,
      dueAt: t.dueAt.toISOString(),
      dueDate: t.dueDate,
      offsetDays: t.offsetDays,
      owner: plan.resolved.get(t.key)!.owner,
      blocked: t.blocked,
      waitsFor: t.dependsOn.map((k) => titles.get(k) ?? k),
      day1Blocking: t.day1Blocking,
      isApproval: t.isApproval,
    })),
    skipped: plan.skipped.map((t) => t.title),
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

async function findOrCreateRequester(tx: Tx, address: string, name?: string): Promise<string> {
  const normalized = normalizeAddress(address);
  await tx
    .insert(users)
    .values({ email: normalized, name: name?.trim() || normalized.split("@")[0], role: "requester" })
    .onConflictDoNothing({ target: users.email });
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.email, normalized));
  return user.id;
}

function runbookSubjectLine(kind: RunbookKind, subject: RunbookSubject, requested = false): string {
  return `${KIND_LABEL[kind]}${requested ? " request" : ""}: ${subject.name}`;
}

async function saveStakeholders(tx: Tx, runbookId: string, list: readonly { role: RunbookStakeholderRole; name?: string; email: string }[]) {
  await tx.delete(runbookStakeholders).where(eq(runbookStakeholders.runbookId, runbookId));
  if (list.length) {
    await tx.insert(runbookStakeholders).values(list.map((s) => ({ runbookId, role: s.role, name: s.name ?? null, email: normalizeAddress(s.email) })));
  }
}

/** Adds someone to a ticket without the "you were added" email (a runbook adds them to every task at once). */
async function addQuietCollaborator(tx: Tx, actor: Actor, ticketId: string, user: { id: string; name: string }) {
  const [row] = await tx
    .insert(ticketCollaborators)
    .values({ ticketId, userId: user.id, addedBy: actor.type === "user" ? actor.id : null })
    .onConflictDoNothing()
    .returning({ userId: ticketCollaborators.userId });
  if (row) {
    await writeTicketEvent(tx, actor, { ticketId, type: "collaborator_added", field: "collaborators", newValue: user.id, meta: { name: user.name, via: "runbook" } });
  }
}

async function createTaskTicket(
  tx: Tx,
  actor: Actor,
  ctx: { runbookId: string; runbookTicket: { id: string; number: number }; requesterId: string; category: string; confidential: boolean; person: string; watcher: { id: string; name: string } | null },
  task: PlannedTask,
  owner: ResolvedOwner,
) {
  const [ticket] = await tx
    .insert(tickets)
    .values({
      subject: `${task.title}: ${ctx.person}`.slice(0, 300),
      requesterId: ctx.requesterId,
      channel: "email",
      status: "open",
      priority: "normal",
      category: ctx.category,
      teamId: owner.teamId,
      assigneeId: owner.assigneeId,
      createdVia: "runbook",
      confidential: ctx.confidential,
      runbookId: ctx.runbookId,
      taskKey: task.key,
      dueAt: task.dueAt,
      blocked: task.blocked,
    })
    .returning({ id: tickets.id, number: tickets.number });
  await writeTicketEvent(tx, actor, { ticketId: ticket.id, type: "created", meta: { via: "runbook", runbookNumber: ctx.runbookTicket.number, taskKey: task.key } });
  if (task.bodyMd.trim()) {
    // The template's instructions, as the task's first internal note.
    const [note] = await tx
      .insert(messages)
      .values({ ticketId: ticket.id, channel: "email", direction: "out", visibility: "internal", authorType: "system", bodyText: task.bodyMd })
      .returning({ id: messages.id });
    await writeTicketEvent(tx, actor, {
      ticketId: ticket.id,
      type: "message_added",
      meta: { via: "runbook", messageId: note.id, direction: "out", visibility: "internal", authorType: "system" },
    });
  }
  await addLinkInTx(tx, actor, { source: ctx.runbookTicket, target: ticket, type: "parent_of", meta: { runbookId: ctx.runbookId } });
  // A confidential task is hidden from its department; whoever runs the
  // runbook must still see every task.
  if (ctx.confidential && ctx.watcher && ctx.watcher.id !== owner.assigneeId) await addQuietCollaborator(tx, actor, ticket.id, ctx.watcher);
  return ticket;
}

/** Start a runbook: the runbook ticket, every task ticket, their links and events, in one transaction. */
export async function start(actor: Actor, input: z.input<typeof StartRunbookInput>): Promise<{ number: number; runbookId: string }> {
  assertCan(actor, "runbook.start");
  const data = parseInput(StartRunbookInput, input);
  const db = getDb();
  const agent = actor.type === "user" && actor.id ? actor.id : null;

  return db.transaction(async (tx) => {
    // A requested runbook already has its ticket; a new one gets one now.
    let existing: Awaited<ReturnType<typeof visibleRunbook>> | null = null;
    if (data.requestedNumber) {
      existing = await visibleRunbook(tx, actor, data.requestedNumber, true);
      if (existing.runbook.state !== "requested") throw new Conflict(`Runbook #${data.requestedNumber} has already started`);
      if (existing.runbook.kind !== data.kind) throw new ValidationFailed({ kind: `This request is for ${existing.runbook.kind}` });
    }
    const teamId = existing?.ticket.teamId ?? (await startingTeamId(tx, agent));
    const assigneeId = existing?.ticket.assigneeId ?? agent;
    const plan = await buildPlan(tx, data, { teamId, assigneeId });
    const subject: RunbookSubject = data.subject;
    const category = KIND_LABEL[data.kind];

    let runbookTicket: { id: string; number: number; status: string };
    let runbookId: string;
    let requesterId: string;
    if (existing) {
      runbookTicket = existing.ticket;
      runbookId = existing.runbook.id;
      requesterId = existing.ticket.requesterId;
      await tx
        .update(tickets)
        .set({ subject: runbookSubjectLine(data.kind, subject), category, assigneeId, confidential: plan.confidential, createdVia: existing.ticket.createdVia, updatedAt: new Date() })
        .where(eq(tickets.id, runbookTicket.id));
      if (existing.ticket.assigneeId !== assigneeId) {
        await writeTicketEvent(tx, actor, { ticketId: runbookTicket.id, type: "assigned", field: "assignee", oldValue: existing.ticket.assigneeId, newValue: assigneeId });
      }
      await setStatusInTx(tx, actor, existing.ticket, "open");
    } else {
      const hr = data.stakeholders.find((s) => s.role === "hr");
      const requesterEmail = data.requesterEmail ?? hr?.email;
      if (requesterEmail) requesterId = await findOrCreateRequester(tx, requesterEmail, data.requesterEmail ? data.requesterName : hr?.name);
      else if (agent) requesterId = agent;
      else throw new ValidationFailed({ requesterEmail: "Enter who asked for this runbook" });
      const [created] = await tx
        .insert(tickets)
        .values({
          subject: runbookSubjectLine(data.kind, subject),
          requesterId,
          channel: "email",
          status: "open",
          priority: "normal",
          category,
          teamId,
          assigneeId,
          createdVia: "runbook",
          confidential: plan.confidential,
        })
        .returning({ id: tickets.id, number: tickets.number, status: tickets.status });
      runbookTicket = created;
      await writeTicketEvent(tx, actor, { ticketId: created.id, type: "created", meta: { via: "runbook" } });
      const [row] = await tx
        .insert(runbooks)
        .values({ ticketId: created.id, kind: data.kind, subject, anchorDate: data.anchorDate })
        .returning({ id: runbooks.id });
      runbookId = row.id;
    }

    await tx
      .update(runbooks)
      .set({
        templateId: plan.template.id,
        templateVersion: plan.version,
        state: "active",
        subject,
        anchorDate: data.anchorDate,
        cutoffAt: plan.cutoffAt,
        timezone: plan.calendar.timezone,
        startedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(runbooks.id, runbookId));
    await tx.update(tickets).set({ runbookId }).where(eq(tickets.id, runbookTicket.id));
    await saveStakeholders(tx, runbookId, data.stakeholders);

    const watcher = assigneeId ? { id: assigneeId, name: (await loadOwners(tx)).staff.get(assigneeId) ?? "" } : null;
    const ctx = { runbookId, runbookTicket, requesterId, category, confidential: plan.confidential, person: subject.name, watcher };
    for (const task of plan.tasks) await createTaskTicket(tx, actor, ctx, task, plan.resolved.get(task.key)!);

    await writeTicketEvent(tx, actor, {
      ticketId: runbookTicket.id,
      type: "runbook_started",
      meta: {
        runbookId,
        templateId: plan.template.id,
        templateName: plan.template.name,
        templateVersion: plan.version,
        anchorDate: data.anchorDate,
        cutoffAt: plan.cutoffAt?.toISOString() ?? null,
        taskCount: plan.tasks.length,
        skipped: plan.skipped.map((t) => t.key),
        confidential: plan.confidential,
      },
    });
    await queueWorkflows(tx, runbookTicket.id, "runbook.started");
    await queueRunbookEvent(tx, { event: "started", runbookId, ticketId: runbookTicket.id });
    return { number: runbookTicket.number, runbookId };
  });
}

/**
 * A runbook asked for through the HR intake form: the runbook ticket and a
 * runbook in state "requested", on the default department, for an agent to
 * review and start. Every field is the form's untrusted text (Rule 9): it's
 * stored as text and never acted on.
 */
export async function createRequested(
  actor: Actor,
  input: z.input<typeof CreateRequestedRunbookInput>,
  db: DbOrTx = getDb(),
): Promise<{ number: number; runbookId: string; ticketId: string }> {
  const data = parseInput(CreateRequestedRunbookInput, input);
  const cutoffAt = data.kind === "offboarding" && data.cutoffAt ? new Date(data.cutoffAt) : null;
  return db.transaction(async (tx) => {
    const requesterId = await findOrCreateRequester(tx, data.hrContact.email, data.hrContact.name);
    // An urgent exit asked for through the form is confidential from the start.
    const [suggested] = data.templateId
      ? await tx.select({ confidentialDefault: runbookTemplates.confidentialDefault }).from(runbookTemplates).where(eq(runbookTemplates.id, data.templateId))
      : [];
    const [ticket] = await tx
      .insert(tickets)
      .values({
        subject: runbookSubjectLine(data.kind, data.subject, true),
        requesterId,
        channel: "email",
        status: "new",
        priority: "normal",
        category: KIND_LABEL[data.kind],
        teamId: await defaultTeamId(tx),
        createdVia: "intake_form",
        confidential: suggested?.confidentialDefault ?? false,
      })
      .returning({ id: tickets.id, number: tickets.number });
    await writeTicketEvent(tx, actor, { ticketId: ticket.id, type: "created", meta: { via: "intake_form" } });
    const [row] = await tx
      .insert(runbooks)
      .values({
        ticketId: ticket.id,
        templateId: data.templateId ?? null,
        kind: data.kind,
        state: "requested",
        subject: data.subject,
        anchorDate: data.anchorDate,
        cutoffAt,
        intakeLinkId: data.intakeLinkId ?? null,
      })
      .returning({ id: runbooks.id });
    await tx.update(tickets).set({ runbookId: row.id }).where(eq(tickets.id, ticket.id));
    const stakeholders: { role: RunbookStakeholderRole; name?: string; email: string }[] = [{ role: "hr", name: data.hrContact.name, email: data.hrContact.email }];
    if (data.subject.managerEmail) stakeholders.push({ role: "manager", name: data.subject.managerName, email: data.subject.managerEmail });
    await saveStakeholders(tx, row.id, stakeholders);

    // The request as the first message, so the ticket reads like any other.
    const [message] = await tx
      .insert(messages)
      .values({ ticketId: ticket.id, channel: "email", direction: "in", visibility: "public", authorType: "requester", authorId: requesterId, bodyText: requestText(data) })
      .returning({ id: messages.id });
    await writeTicketEvent(tx, actor, {
      ticketId: ticket.id,
      type: "message_added",
      meta: { via: "intake_form", messageId: message.id, direction: "in", visibility: "public", authorType: "requester" },
    });
    return { number: ticket.number, runbookId: row.id, ticketId: ticket.id };
  });
}

function requestText(data: z.infer<typeof CreateRequestedRunbookInput>): string {
  const s = data.subject;
  const lines = [
    `${KIND_LABEL[data.kind]} request from the HR intake form.`,
    "",
    `Person: ${s.name}`,
    s.title && `Job title: ${s.title}`,
    s.department && `Department: ${s.department}`,
    s.managerName || s.managerEmail ? `Manager: ${[s.managerName, s.managerEmail].filter(Boolean).join(", ")}` : undefined,
    s.location && `Location: ${s.location}`,
    s.employmentType && `Employment type: ${s.employmentType}`,
    `${data.kind === "onboarding" ? "Start date" : "Last day"}: ${data.anchorDate}`,
    data.kind === "offboarding" && data.cutoffAt ? `Access ends: ${data.cutoffAt}` : undefined,
    s.personalEmail && `Personal email: ${s.personalEmail}`,
    s.equipment && `Equipment: ${s.equipment}`,
    s.notes && `Notes: ${s.notes}`,
    "",
    `HR contact: ${[data.hrContact.name, data.hrContact.email].filter(Boolean).join(", ")}`,
  ];
  return lines.filter((l): l is string => l !== undefined && l !== "").join("\n").replace("form.\nPerson", "form.\n\nPerson");
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** A runbook ticket's runbook: person, dates, stakeholders, progress and tasks. */
export async function get(actor: Actor, input: z.input<typeof RunbookNumberInput>): Promise<RunbookDto> {
  const { number } = parseInput(RunbookNumberInput, input);
  const db = getDb();
  const row = await visibleRunbook(db, actor, number);
  return toRunbookDto(db, row.ticket, row.runbook);
}

async function toRunbookDto(db: DbOrTx, ticket: typeof tickets.$inferSelect, runbook: typeof runbooks.$inferSelect): Promise<RunbookDto> {
  const [template, stakeholders, taskRows, owners] = await Promise.all([
    runbook.templateId ? db.select().from(runbookTemplates).where(eq(runbookTemplates.id, runbook.templateId)).then((r) => r[0]) : undefined,
    db.select().from(runbookStakeholders).where(eq(runbookStakeholders.runbookId, runbook.id)).orderBy(asc(runbookStakeholders.role)),
    db
      .select({
        number: tickets.number,
        taskKey: tickets.taskKey,
        subject: tickets.subject,
        status: tickets.status,
        blocked: tickets.blocked,
        dueAt: tickets.dueAt,
        teamId: tickets.teamId,
        assigneeId: tickets.assigneeId,
      })
      .from(tickets)
      .where(and(eq(tickets.runbookId, runbook.id), isNotNull(tickets.taskKey))),
    loadOwners(db),
  ]);
  const steps = runbook.templateId && runbook.templateVersion ? (await loadTemplate(db, runbook.templateId, runbook.templateVersion)).tasks : [];
  const stepByKey = new Map(steps.map((s) => [s.key, s]));
  const now = Date.now();
  const tasks: RunbookTaskDto[] = taskRows.map((t) => {
    const step = stepByKey.get(t.taskKey!);
    const done = isDone(t.status);
    const role = step?.ownerKind === "stakeholder" ? (step.ownerStakeholderRole ?? "manager") : null;
    const person = role ? stakeholders.find((s) => s.role === role) : undefined;
    const owner: TaskOwnerDto = role
      ? { kind: "stakeholder", label: person ? `${ROLE_LABEL[role]} (${person.name || person.email})` : ROLE_LABEL[role] }
      : t.assigneeId && owners.staff.has(t.assigneeId)
        ? { kind: "agent", label: owners.staff.get(t.assigneeId)! }
        : { kind: "department", label: (t.teamId && owners.teams.get(t.teamId)?.name) || "No department" };
    return {
      number: t.number,
      key: t.taskKey!,
      title: step?.title ?? t.subject,
      status: t.status,
      done,
      blocked: t.blocked && !done,
      dueAt: t.dueAt?.toISOString() ?? null,
      overdue: !done && t.dueAt !== null && t.dueAt.getTime() < now,
      offsetDays: step?.offsetDays ?? null,
      owner,
      day1Blocking: step?.day1Blocking ?? false,
      isApproval: step?.isApproval ?? false,
    };
  });
  tasks.sort((a, b) => (a.dueAt ?? "").localeCompare(b.dueAt ?? "") || (stepByKey.get(a.key)?.position ?? 0) - (stepByKey.get(b.key)?.position ?? 0));
  return {
    id: runbook.id,
    ticketNumber: ticket.number,
    kind: runbook.kind,
    state: runbook.state,
    template: template ? { id: template.id, name: template.name, version: runbook.templateVersion } : null,
    subject: runbook.subject,
    anchorDate: runbook.anchorDate,
    cutoffAt: runbook.cutoffAt?.toISOString() ?? null,
    timezone: runbook.timezone,
    confidential: ticket.confidential,
    stakeholders: stakeholders.map((s) => ({ role: s.role, name: s.name, email: s.email })),
    startedAt: runbook.startedAt?.toISOString() ?? null,
    completedAt: runbook.completedAt?.toISOString() ?? null,
    fromIntakeForm: ticket.createdVia === "intake_form",
    progress: { done: tasks.filter((t) => t.done).length, total: tasks.length, overdue: tasks.filter((t) => t.overdue).length },
    tasks,
  };
}

/** Whether a ticket is a runbook or one of its tasks, for the ticket page. Assumes the caller already checked access. */
export async function contextFor(actor: Actor, input: z.input<typeof RunbookNumberInput>): Promise<RunbookContextDto> {
  const { number } = parseInput(RunbookNumberInput, input);
  const db = getDb();
  const [ticket] = await db.select().from(tickets).where(eq(tickets.number, number));
  if (!ticket?.runbookId) return null;
  await assertTicketVisible(actor, ticket, db, `Ticket #${number} not found`);
  const [runbook] = await db.select().from(runbooks).where(eq(runbooks.id, ticket.runbookId));
  if (!runbook) return null;
  if (ticket.taskKey === null) return { role: "runbook", runbook: await toRunbookDto(db, ticket, runbook) };
  const [parent] = await db.select({ number: tickets.number }).from(tickets).where(eq(tickets.id, runbook.ticketId));
  const step =
    runbook.templateId && runbook.templateVersion
      ? (await loadTemplate(db, runbook.templateId, runbook.templateVersion)).tasks.find((t) => t.key === ticket.taskKey)
      : undefined;
  return {
    role: "task",
    taskId: ticket.id,
    runbookNumber: parent.number,
    runbookState: runbook.state,
    kind: runbook.kind,
    personName: runbook.subject.name,
    title: step?.title ?? ticket.subject,
    dueAt: ticket.dueAt?.toISOString() ?? null,
    blocked: ticket.blocked && !isDone(ticket.status),
    overdue: !isDone(ticket.status) && !ticket.blocked && ticket.dueAt !== null && ticket.dueAt.getTime() < Date.now(),
    isApproval: step?.isApproval ?? false,
  };
}

// ---------------------------------------------------------------------------
// Changing the key date
// ---------------------------------------------------------------------------

/** Move the start date or last day (and cut-off). Every open task's due date moves with it; closed tasks keep theirs. */
export async function changeAnchor(actor: Actor, input: z.input<typeof ChangeAnchorInput>): Promise<{ moved: number }> {
  assertCan(actor, "runbook.update");
  const data = parseInput(ChangeAnchorInput, input);
  return getDb().transaction(async (tx) => {
    const { ticket, runbook } = await visibleRunbook(tx, actor, data.number, true);
    if (runbook.state !== "active" && runbook.state !== "requested") throw new Conflict(`Runbook #${data.number} is ${runbook.state}`);
    const calendar = await runbookCalendar(tx);
    const cutoffAt = cutoffInstant(runbook.kind, data, calendar, runbook.cutoffAt);
    const sameCutoff = (cutoffAt?.getTime() ?? null) === (runbook.cutoffAt?.getTime() ?? null);
    if (data.anchorDate === runbook.anchorDate && sameCutoff) return { moved: 0 };

    await tx.update(runbooks).set({ anchorDate: data.anchorDate, cutoffAt, updatedAt: new Date() }).where(eq(runbooks.id, runbook.id));

    let moved = 0;
    if (runbook.state === "active" && runbook.templateId && runbook.templateVersion) {
      const steps = new Map((await loadTemplate(tx, runbook.templateId, runbook.templateVersion)).tasks.map((s) => [s.key, s]));
      const open = await tx
        .select({ id: tickets.id, taskKey: tickets.taskKey, dueAt: tickets.dueAt })
        .from(tickets)
        .where(and(eq(tickets.runbookId, runbook.id), isNotNull(tickets.taskKey), notInArray(tickets.status, [...DONE_STATUSES])));
      for (const task of open) {
        // Each task keeps the offset it started with (its template version's step).
        const step = steps.get(task.taskKey!);
        if (!step) continue;
        const { dueAt } = taskDueAt({ kind: runbook.kind, anchorDate: data.anchorDate, offsetDays: step.offsetDays, dueTime: step.dueTime, cutoffAt }, calendar);
        if (task.dueAt?.getTime() === dueAt.getTime()) continue;
        await tx.update(tickets).set({ dueAt, updatedAt: new Date() }).where(eq(tickets.id, task.id));
        await writeTicketEvent(tx, actor, {
          ticketId: task.id,
          type: "field_changed",
          field: "due_at",
          oldValue: task.dueAt?.toISOString() ?? null,
          newValue: dueAt.toISOString(),
          meta: { via: "runbook_anchor_changed" },
        });
        moved++;
      }
    }
    await writeTicketEvent(tx, actor, {
      ticketId: ticket.id,
      type: "runbook_anchor_changed",
      field: "anchor_date",
      oldValue: runbook.anchorDate,
      newValue: data.anchorDate,
      meta: { cutoffFrom: runbook.cutoffAt?.toISOString() ?? null, cutoffTo: cutoffAt?.toISOString() ?? null, moved },
    });
    return { moved };
  });
}

// ---------------------------------------------------------------------------
// Task lifecycle
// ---------------------------------------------------------------------------

/**
 * Called whenever a runbook's task ticket changes status (tickets.update,
 * completeTask), inside the same transaction. When a task closes: tasks
 * waiting only on finished work unblock, and the runbook resolves itself
 * once every task is closed. A rejected approval (its latest approval_decided
 * says "rejected") closes its task but releases nothing behind it.
 */
export async function onTaskStatusChanged(
  tx: Tx,
  actor: Actor,
  task: { id: string; runbookId: string | null; taskKey: string | null },
  from: string,
  to: string,
): Promise<void> {
  if (!task.runbookId || !task.taskKey || isDone(from) === isDone(to)) return;
  const [runbook] = await tx.select().from(runbooks).where(eq(runbooks.id, task.runbookId)).for("update");
  if (!runbook || runbook.state === "cancelled" || runbook.state === "requested") return;

  if (!isDone(to)) {
    // A task reopened after the runbook finished: the runbook is back in progress.
    if (runbook.state === "complete") {
      await tx.update(runbooks).set({ state: "active", completedAt: null, updatedAt: new Date() }).where(eq(runbooks.id, runbook.id));
      const [parent] = await tx.select({ id: tickets.id, status: tickets.status }).from(tickets).where(eq(tickets.id, runbook.ticketId));
      await setStatusInTx(tx, systemActor(), parent, "open");
    }
    return;
  }

  await queueWorkflows(tx, task.id, "runbook.task_completed");
  const steps = runbook.templateId && runbook.templateVersion ? (await loadTemplate(tx, runbook.templateId, runbook.templateVersion)).tasks : [];
  const dependsOn = new Map(steps.map((s) => [s.key, s.dependsOn]));
  const rows = await tx
    .select({
      id: tickets.id,
      taskKey: tickets.taskKey,
      status: tickets.status,
      blocked: tickets.blocked,
    })
    .from(tickets)
    .where(and(eq(tickets.runbookId, runbook.id), isNotNull(tickets.taskKey)));
  const rejected = await rejectedTasks(tx, rows.map((r) => r.id));

  const keys = new Set(rows.map((r) => r.taskKey!));
  const ready = newlyUnblocked(
    rows.map((r) => ({
      key: r.taskKey!,
      // Only dependencies that became tasks count (the same rule as at start).
      dependsOn: (dependsOn.get(r.taskKey!) ?? []).filter((k) => keys.has(k)),
      blocked: r.blocked,
      state: isDone(r.status) ? (rejected.has(r.id) ? "rejected" : "done") : "open",
    })),
  );
  for (const key of ready) {
    const row = rows.find((r) => r.taskKey === key)!;
    await tx.update(tickets).set({ blocked: false, updatedAt: new Date() }).where(eq(tickets.id, row.id));
    await writeTicketEvent(tx, actor, { ticketId: row.id, type: "task_unblocked", field: "blocked", oldValue: true, newValue: false, meta: { after: task.taskKey } });
    await queueRunbookEvent(tx, { event: "task_unblocked", runbookId: runbook.id, ticketId: task.id, taskId: row.id });
  }

  if (runbook.state === "active" && rows.every((r) => isDone(r.status))) {
    const system = systemActor();
    await tx.update(runbooks).set({ state: "complete", completedAt: new Date(), updatedAt: new Date() }).where(eq(runbooks.id, runbook.id));
    const [parent] = await tx.select({ id: tickets.id, status: tickets.status }).from(tickets).where(eq(tickets.id, runbook.ticketId));
    await setStatusInTx(tx, system, parent, "resolved");
    await writeTicketEvent(tx, system, { ticketId: parent.id, type: "runbook_completed", meta: { runbookId: runbook.id, taskCount: rows.length } });
    await queueWorkflows(tx, parent.id, "runbook.completed");
    await queueRunbookEvent(tx, { event: "completed", runbookId: runbook.id, ticketId: task.id });
  }
}

export type CompleteTaskOptions = {
  /** A rejected approval: the task resolves, but the tasks waiting on it stay blocked. */
  rejected?: boolean;
  /** Recorded on the status change, e.g. { stakeholder: { email, role } } or { decision, reason }. */
  meta?: Record<string, unknown>;
};

/**
 * Tasks whose latest decision is a rejection: an approval_decided event, or
 * the decision completeTask recorded on its "resolved" event.
 */
async function rejectedTasks(tx: Tx, taskIds: string[]): Promise<Set<string>> {
  if (taskIds.length === 0) return new Set();
  const decisions = await tx
    .select({ ticketId: ticketEvents.ticketId, decision: sql<string>`${ticketEvents.meta} ->> 'decision'` })
    .from(ticketEvents)
    .where(
      and(
        inArray(ticketEvents.ticketId, taskIds),
        inArray(ticketEvents.type, ["approval_decided", "resolved"]),
        sql`${ticketEvents.meta} ->> 'decision' is not null`,
      ),
    )
    .orderBy(asc(ticketEvents.createdAt));
  const latest = new Map<string, string>();
  for (const d of decisions) latest.set(d.ticketId, d.decision);
  return new Set([...latest].filter(([, decision]) => decision === "rejected").map(([id]) => id));
}

/**
 * Close a task for the runbook: a stakeholder's "Mark done" link, or an
 * approval decision. Pass the caller's transaction. Skips "required to
 * resolve" fields (nobody could fill them from a link). Returns the tasks a
 * rejection left waiting, so the caller can tell the runbook's assignee.
 */
export async function completeTask(
  tx: Tx,
  actor: Actor,
  taskTicketId: string,
  options: CompleteTaskOptions = {},
): Promise<{ completed: boolean; pausedTaskIds: string[] }> {
  const [task] = await tx
    .select({ id: tickets.id, status: tickets.status, runbookId: tickets.runbookId, taskKey: tickets.taskKey })
    .from(tickets)
    .where(eq(tickets.id, taskTicketId))
    .for("update");
  if (!task?.taskKey) throw new NotFound("Task not found");
  if (isDone(task.status)) return { completed: false, pausedTaskIds: [] };
  const meta = { ...options.meta, ...(options.rejected ? { decision: "rejected" } : {}) };
  await setStatusInTx(tx, actor, task, "resolved", meta);
  await onTaskStatusChanged(tx, actor, task, task.status, "resolved");
  if (!options.rejected || !task.runbookId) return { completed: true, pausedTaskIds: [] };
  // Open tasks that wait on this one directly, and so stay blocked.
  const [runbook] = await tx.select({ templateId: runbooks.templateId, version: runbooks.templateVersion }).from(runbooks).where(eq(runbooks.id, task.runbookId));
  const steps = runbook?.templateId && runbook.version ? (await loadTemplate(tx, runbook.templateId, runbook.version)).tasks : [];
  const waiting = steps.filter((s) => s.dependsOn.includes(task.taskKey!)).map((s) => s.key);
  if (waiting.length === 0) return { completed: true, pausedTaskIds: [] };
  const paused = await tx
    .select({ id: tickets.id })
    .from(tickets)
    .where(and(eq(tickets.runbookId, task.runbookId), inArray(tickets.taskKey, waiting), eq(tickets.blocked, true), notInArray(tickets.status, [...DONE_STATUSES])));
  return { completed: true, pausedTaskIds: paused.map((p) => p.id) };
}

/**
 * The runbook ticket can't be resolved or closed by hand while it has open
 * tasks: finishing (or cancelling) the tasks finishes the runbook. Called by
 * tickets.update before it changes a status.
 */
export async function assertCanCloseByHand(tx: Tx, ticket: { id: string; runbookId: string | null; taskKey: string | null }, to: string): Promise<void> {
  if (!ticket.runbookId || ticket.taskKey !== null || !isDone(to)) return;
  // A request from the intake form ends by being started or cancelled, so
  // the runbook's state never disagrees with its ticket.
  const [runbook] = await tx.select({ state: runbooks.state }).from(runbooks).where(eq(runbooks.id, ticket.runbookId));
  if (runbook?.state === "requested") throw new ValidationFailed({ status: "Start this runbook, or cancel the request" });
  const [open] = await tx
    .select({ id: tickets.id })
    .from(tickets)
    .where(and(eq(tickets.runbookId, ticket.runbookId), isNotNull(tickets.taskKey), notInArray(tickets.status, [...DONE_STATUSES])))
    .limit(1);
  if (open) throw new ValidationFailed({ status: "Finish or cancel the runbook's open tasks first" });
}

/** A runbook's task ticket (not the runbook ticket itself). */
export function isTaskTicket(ticket: { runbookId: string | null; taskKey: string | null }): boolean {
  return ticket.runbookId !== null && ticket.taskKey !== null;
}

/** Whether this ticket is a runbook task, read fresh. For callers that only hold its id. */
export async function isRunbookTask(db: DbOrTx, ticketId: string): Promise<boolean> {
  const [row] = await db.select({ runbookId: tickets.runbookId, taskKey: tickets.taskKey }).from(tickets).where(eq(tickets.id, ticketId));
  return row ? isTaskTicket(row) : false;
}

/**
 * Every status check tickets.update runs for runbooks, before it changes
 * anything: the runbook ticket can't be closed by hand while work is open
 * (assertCanCloseByHand), and an approval task closes only through its
 * decision, so every approval is on record as approved or rejected.
 */
export async function assertStatusChangeAllowed(tx: Tx, ticket: { id: string; runbookId: string | null; taskKey: string | null }, to: string): Promise<void> {
  await assertCanCloseByHand(tx, ticket, to);
  if (!isTaskTicket(ticket) || !isDone(to)) return;
  const [runbook] = await tx.select({ templateId: runbooks.templateId, version: runbooks.templateVersion }).from(runbooks).where(eq(runbooks.id, ticket.runbookId!));
  if (!runbook?.templateId || !runbook.version) return;
  const [step] = await tx
    .select({ isApproval: runbookTemplateTasks.isApproval })
    .from(runbookTemplateTasks)
    .where(and(eq(runbookTemplateTasks.templateId, runbook.templateId), eq(runbookTemplateTasks.version, runbook.version), eq(runbookTemplateTasks.key, ticket.taskKey!)));
  if (!step?.isApproval) return;
  const [decided] = await tx
    .select({ id: ticketEvents.id })
    .from(ticketEvents)
    .where(and(eq(ticketEvents.ticketId, ticket.id), eq(ticketEvents.type, "approval_decided")))
    .limit(1);
  if (!decided) throw new ValidationFailed({ status: "Approve or reject this task instead: the decision is what closes it" });
}

// ---------------------------------------------------------------------------
// Cancel
// ---------------------------------------------------------------------------

/** Cancel a runbook: every open task closes, then the runbook ticket. */
export async function cancel(actor: Actor, input: z.input<typeof CancelRunbookInput>): Promise<{ closedTasks: number }> {
  assertCan(actor, "runbook.update");
  const data = parseInput(CancelRunbookInput, input);
  return getDb().transaction(async (tx) => {
    const { ticket, runbook } = await visibleRunbook(tx, actor, data.number, true);
    if (runbook.state === "complete" || runbook.state === "cancelled") throw new Conflict(`Runbook #${data.number} is already ${runbook.state}`);
    // Cancelled first, so closing the tasks below doesn't complete the runbook.
    await tx.update(runbooks).set({ state: "cancelled", updatedAt: new Date() }).where(eq(runbooks.id, runbook.id));
    const open = await tx
      .select({ id: tickets.id, status: tickets.status })
      .from(tickets)
      .where(and(eq(tickets.runbookId, runbook.id), isNotNull(tickets.taskKey), notInArray(tickets.status, [...DONE_STATUSES])));
    const system = systemActor();
    for (const task of open) {
      await setStatusInTx(tx, system, task, "closed");
      // A closed task waits on nothing any more (Rule 6: the change is on record too).
      if (await isBlocked(tx, task.id)) {
        await tx.update(tickets).set({ blocked: false }).where(eq(tickets.id, task.id));
        await writeTicketEvent(tx, system, { ticketId: task.id, type: "field_changed", field: "blocked", oldValue: true, newValue: false, meta: { via: "runbook_cancelled" } });
      }
      await writeTicketEvent(tx, actor, { ticketId: task.id, type: "runbook_cancelled", meta: { runbookId: runbook.id, reason: data.reason ?? null } });
    }
    await setStatusInTx(tx, actor, ticket, "closed");
    await writeTicketEvent(tx, actor, { ticketId: ticket.id, type: "runbook_cancelled", meta: { runbookId: runbook.id, reason: data.reason ?? null, closedTasks: open.length } });
    await queueRunbookEvent(tx, { event: "cancelled", runbookId: runbook.id, ticketId: ticket.id });
    return { closedTasks: open.length };
  });
}

async function isBlocked(tx: Tx, ticketId: string): Promise<boolean> {
  const [row] = await tx.select({ blocked: tickets.blocked }).from(tickets).where(eq(tickets.id, ticketId));
  return row?.blocked ?? false;
}
