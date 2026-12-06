// HR runbook templates: the steps of an onboarding or offboarding, each with
// an owner, a due date counted in business days from the key date, the
// steps it waits for, and optional conditions.
//
// Templates are versioned. Saving the task list writes a new set of task
// rows under the next version number; runbooks record the version they
// started with, so editing a template never changes a runbook already
// running. Templates are archived, never deleted.
//
// Who may do what (lib/auth/can.ts):
// - runbook.start: read templates (agents pick one to start a runbook)
// - runbook_template.manage: everything else (admins)

import { and, asc, count, desc, eq, inArray, isNull, max, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb, type Db } from "@/lib/db/client";
import { runbookTemplates, runbookTemplateTasks, teams, users } from "@/lib/db/schema";
import { RUNBOOK_KINDS, RUNBOOK_OWNER_KINDS, RUNBOOK_STAKEHOLDER_ROLES } from "@/lib/db/schema/enums";
import { Conflict, NotFound, ValidationFailed } from "@/lib/errors";
import { RUNBOOK_TASK_FIELDS } from "@/lib/runbooks/plan";
import { writeAdminEvent } from "@/lib/settings";
import { ConditionsSchema, validateConditions, type Conditions } from "@/lib/workflows/conditions";
import { parseInput } from "./shared";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DbOrTx = Db | Tx;

export const MAX_TEMPLATE_TASKS = 100;

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

const Id = z.object({ id: z.uuid() });

export const TemplateTaskInput = z.object({
  /** Stable slug; other tasks' dependencies refer to it. */
  key: z
    .string()
    .trim()
    .min(1, "Give the step a key")
    .max(60, "Keep the key under 60 characters")
    .regex(/^[a-z][a-z0-9_]*$/, "Use lower-case letters, digits and _ , starting with a letter"),
  title: z.string().trim().min(1, "Give the step a title").max(200, "Keep the title under 200 characters"),
  bodyMd: z.string().max(20_000, "Keep the instructions under 20,000 characters").default(""),
  ownerKind: z.enum(RUNBOOK_OWNER_KINDS),
  ownerTeamId: z.uuid().nullish(),
  ownerUserId: z.uuid().nullish(),
  ownerStakeholderRole: z.enum(RUNBOOK_STAKEHOLDER_ROLES).nullish(),
  /** Business days from the key date; negative is before it. */
  offsetDays: z.number().int().min(-60, "At most 60 business days before").max(260, "At most 260 business days after"),
  /** Local time of day, "HH:MM". */
  dueTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 17:00")
    .nullish(),
  dependsOn: z.array(z.string().trim()).max(50).default([]),
  conditions: ConditionsSchema.default({ all: [] }),
  day1Blocking: z.boolean().default(false),
  isApproval: z.boolean().default(false),
});
export type TemplateTaskInput = z.input<typeof TemplateTaskInput>;

const TemplateMeta = {
  name: z.string().trim().min(1, "Give the template a name").max(120, "Keep the name under 120 characters"),
  description: z.string().trim().max(500, "Keep the description under 500 characters").nullish(),
  confidentialDefault: z.boolean(),
};

export const ListTemplatesInput = z.object({ includeArchived: z.boolean().default(false), kind: z.enum(RUNBOOK_KINDS).optional() });
export const GetTemplateInput = Id.extend({ version: z.number().int().min(1).optional() });
export const CreateTemplateInput = z.object({
  kind: z.enum(RUNBOOK_KINDS),
  ...TemplateMeta,
  confidentialDefault: TemplateMeta.confidentialDefault.default(false),
  tasks: z.array(TemplateTaskInput).min(1, "Add at least one step").max(MAX_TEMPLATE_TASKS),
});
export const UpdateTemplateInput = Id.extend({
  name: TemplateMeta.name.optional(),
  description: TemplateMeta.description,
  confidentialDefault: TemplateMeta.confidentialDefault.optional(),
  /** Given: saves a new version with exactly these steps. */
  tasks: z.array(TemplateTaskInput).min(1, "Add at least one step").max(MAX_TEMPLATE_TASKS).optional(),
});

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type TemplateTaskDto = {
  key: string;
  title: string;
  bodyMd: string;
  ownerKind: (typeof RUNBOOK_OWNER_KINDS)[number];
  ownerTeamId: string | null;
  ownerUserId: string | null;
  ownerStakeholderRole: (typeof RUNBOOK_STAKEHOLDER_ROLES)[number] | null;
  offsetDays: number;
  dueTime: string | null;
  dependsOn: string[];
  conditions: Conditions;
  day1Blocking: boolean;
  isApproval: boolean;
  position: number;
};

export type TemplateSummaryDto = {
  id: string;
  kind: (typeof RUNBOOK_KINDS)[number];
  name: string;
  description: string | null;
  confidentialDefault: boolean;
  version: number;
  archived: boolean;
  position: number;
  taskCount: number;
  updatedAt: string;
};

export type TemplateDto = TemplateSummaryDto & { tasks: TemplateTaskDto[]; versions: { version: number; savedAt: string; taskCount: number }[] };

// ---------------------------------------------------------------------------
// The task list rules (pure, exported for tests)
// ---------------------------------------------------------------------------

type TaskShape = { key: string; dependsOn: readonly string[] };

/**
 * Every problem with a task list, keyed like "tasks.2.dependsOn". Keys are
 * unique, dependencies name other steps in the list, and following them
 * never comes back round (a step can't wait for itself, however indirectly).
 */
export function taskListIssues(tasks: readonly TaskShape[]): Record<string, string> {
  const issues: Record<string, string> = {};
  const seen = new Map<string, number>();
  tasks.forEach((t, i) => {
    if (seen.has(t.key)) issues[`tasks.${i}.key`] = `Another step already uses the key "${t.key}"`;
    else seen.set(t.key, i);
  });
  tasks.forEach((t, i) => {
    for (const dep of t.dependsOn) {
      if (dep === t.key) issues[`tasks.${i}.dependsOn`] = "A step can't wait for itself";
      else if (!seen.has(dep)) issues[`tasks.${i}.dependsOn`] = `There's no step with the key "${dep}"`;
    }
  });
  if (Object.keys(issues).length) return issues;

  // Depth-first walk; a step met again while still on the path is a loop.
  const byKey = new Map(tasks.map((t) => [t.key, t]));
  const state = new Map<string, "visiting" | "done">();
  const loopAt = (key: string, path: string[]): string[] | null => {
    if (state.get(key) === "done") return null;
    if (state.get(key) === "visiting") return [...path.slice(path.indexOf(key)), key];
    state.set(key, "visiting");
    for (const dep of byKey.get(key)!.dependsOn) {
      const loop = loopAt(dep, [...path, key]);
      if (loop) return loop;
    }
    state.set(key, "done");
    return null;
  };
  for (const t of tasks) {
    const loop = loopAt(t.key, []);
    if (loop) {
      issues[`tasks.${seen.get(t.key)}.dependsOn`] = `These steps wait for each other in a loop: ${loop.join(" → ")}`;
      break;
    }
  }
  return issues;
}

/** The owner fields that go with the owner kind (and nothing else), or an issue. */
function ownerIssue(task: z.infer<typeof TemplateTaskInput>): string | null {
  switch (task.ownerKind) {
    case "department":
      return task.ownerTeamId && !task.ownerUserId && !task.ownerStakeholderRole ? null : "Pick the department that owns this step";
    case "agent":
      return task.ownerUserId && !task.ownerTeamId && !task.ownerStakeholderRole ? null : "Pick the person who owns this step";
    case "stakeholder":
      return task.ownerStakeholderRole && !task.ownerTeamId && !task.ownerUserId ? null : "Pick who owns this step: HR, the manager, facilities or finance";
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type TemplateRow = typeof runbookTemplates.$inferSelect;
type TaskRow = typeof runbookTemplateTasks.$inferSelect;

function toTaskDto(row: TaskRow): TemplateTaskDto {
  return {
    key: row.key,
    title: row.title,
    bodyMd: row.bodyMd,
    ownerKind: row.ownerKind,
    ownerTeamId: row.ownerTeamId,
    ownerUserId: row.ownerUserId,
    ownerStakeholderRole: row.ownerStakeholderRole,
    offsetDays: row.offsetDays,
    // Postgres "time" reads back as "17:00:00".
    dueTime: row.dueTime ? row.dueTime.slice(0, 5) : null,
    dependsOn: row.dependsOn,
    conditions: (row.conditions as Conditions) ?? { all: [] },
    day1Blocking: row.day1Blocking,
    isApproval: row.isApproval,
    position: row.position,
  };
}

function toSummary(row: TemplateRow, taskCount: number): TemplateSummaryDto {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    description: row.description,
    confidentialDefault: row.confidentialDefault,
    version: row.version,
    archived: row.archivedAt !== null,
    position: row.position,
    taskCount,
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function loadRow(db: DbOrTx, id: string): Promise<TemplateRow> {
  const [row] = await db.select().from(runbookTemplates).where(eq(runbookTemplates.id, id)).limit(1);
  if (!row) throw new NotFound("There's no runbook template with this id");
  return row;
}

/**
 * Checks a task list: the shape rules above, owners that exist (an active
 * department, an agent or admin), and conditions that fit the runbook fields.
 */
async function checkTasks(db: DbOrTx, tasks: z.infer<typeof TemplateTaskInput>[]): Promise<void> {
  const issues = taskListIssues(tasks);
  tasks.forEach((task, i) => {
    const owner = ownerIssue(task);
    if (owner) issues[`tasks.${i}.owner`] ??= owner;
    for (const issue of validateConditions(task.conditions, RUNBOOK_TASK_FIELDS)) {
      issues[`tasks.${i}.conditions${issue.path ? `.${issue.path}` : ""}`] ??= issue.message;
    }
    // A step's conditions are read once, when the runbook starts: there's no change to look at.
    if (JSON.stringify(task.conditions).includes('"op":"changed_to"')) {
      issues[`tasks.${i}.conditions`] ??= "A step's conditions can't use \"changed to\": they're checked once, when the runbook starts";
    }
  });

  const teamIds = [...new Set(tasks.flatMap((t) => (t.ownerKind === "department" && t.ownerTeamId ? [t.ownerTeamId] : [])))];
  const userIds = [...new Set(tasks.flatMap((t) => (t.ownerKind === "agent" && t.ownerUserId ? [t.ownerUserId] : [])))];
  const [activeTeams, staff] = await Promise.all([
    teamIds.length ? db.select({ id: teams.id }).from(teams).where(and(inArray(teams.id, teamIds), isNull(teams.archivedAt))) : [],
    userIds.length ? db.select({ id: users.id }).from(users).where(and(inArray(users.id, userIds), inArray(users.role, ["admin", "agent"]))) : [],
  ]);
  const okTeams = new Set(activeTeams.map((t) => t.id));
  const okUsers = new Set(staff.map((u) => u.id));
  tasks.forEach((task, i) => {
    if (task.ownerKind === "department" && task.ownerTeamId && !okTeams.has(task.ownerTeamId)) {
      issues[`tasks.${i}.owner`] ??= "That department doesn't exist or is archived";
    }
    if (task.ownerKind === "agent" && task.ownerUserId && !okUsers.has(task.ownerUserId)) {
      issues[`tasks.${i}.owner`] ??= "That person isn't an agent or admin";
    }
  });
  if (Object.keys(issues).length) throw new ValidationFailed(issues);
}

/** Writes one version's task rows. Owner fields not used by the owner kind are stored empty. */
async function insertTasks(tx: Tx, templateId: string, version: number, tasks: z.infer<typeof TemplateTaskInput>[]) {
  await tx.insert(runbookTemplateTasks).values(
    tasks.map((t, position) => ({
      templateId,
      version,
      key: t.key,
      title: t.title,
      bodyMd: t.bodyMd,
      ownerKind: t.ownerKind,
      ownerTeamId: t.ownerKind === "department" ? (t.ownerTeamId ?? null) : null,
      ownerUserId: t.ownerKind === "agent" ? (t.ownerUserId ?? null) : null,
      ownerStakeholderRole: t.ownerKind === "stakeholder" ? (t.ownerStakeholderRole ?? null) : null,
      offsetDays: t.offsetDays,
      dueTime: t.dueTime ?? null,
      dependsOn: t.dependsOn,
      conditions: t.conditions as Record<string, unknown>,
      day1Blocking: t.day1Blocking,
      isApproval: t.isApproval,
      position,
    })),
  );
}

/** The parts of a task list that matter, for "did the steps change?". */
function comparable(tasks: readonly Omit<TemplateTaskDto, "position">[]): string {
  return JSON.stringify(
    tasks.map((t) => [
      t.key,
      t.title,
      t.bodyMd,
      t.ownerKind,
      t.ownerKind === "department" ? (t.ownerTeamId ?? null) : null,
      t.ownerKind === "agent" ? (t.ownerUserId ?? null) : null,
      t.ownerKind === "stakeholder" ? (t.ownerStakeholderRole ?? null) : null,
      t.offsetDays,
      t.dueTime ?? null,
      t.dependsOn,
      t.conditions,
      t.day1Blocking,
      t.isApproval,
    ]),
  );
}

/**
 * One version's steps, in order. Internal (no actor): the runbooks service
 * reads the version a runbook starts from, or started from.
 */
export async function templateTasks(templateId: string, version: number, db: DbOrTx = getDb()): Promise<TemplateTaskDto[]> {
  const rows = await db
    .select()
    .from(runbookTemplateTasks)
    .where(and(eq(runbookTemplateTasks.templateId, templateId), eq(runbookTemplateTasks.version, version)))
    .orderBy(asc(runbookTemplateTasks.position));
  return rows.map(toTaskDto);
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export async function listTemplates(actor: Actor, input: z.input<typeof ListTemplatesInput> = {}): Promise<TemplateSummaryDto[]> {
  assertCan(actor, "runbook.start");
  const { includeArchived, kind } = parseInput(ListTemplatesInput, input);
  const db = getDb();
  const rows = await db
    .select()
    .from(runbookTemplates)
    .where(and(includeArchived ? undefined : isNull(runbookTemplates.archivedAt), kind ? eq(runbookTemplates.kind, kind) : undefined))
    .orderBy(asc(runbookTemplates.position), asc(runbookTemplates.name));
  if (rows.length === 0) return [];
  // Steps in each template's current version.
  const counts = await db
    .select({ templateId: runbookTemplateTasks.templateId, n: count() })
    .from(runbookTemplateTasks)
    .innerJoin(runbookTemplates, and(eq(runbookTemplates.id, runbookTemplateTasks.templateId), eq(runbookTemplates.version, runbookTemplateTasks.version)))
    .where(inArray(runbookTemplateTasks.templateId, rows.map((r) => r.id)))
    .groupBy(runbookTemplateTasks.templateId);
  const byId = new Map(counts.map((c) => [c.templateId, Number(c.n)]));
  return rows.map((r) => toSummary(r, byId.get(r.id) ?? 0));
}

/** A template with the steps of its current version (or the version asked for), and its version history. */
export async function getTemplate(actor: Actor, input: z.input<typeof GetTemplateInput>): Promise<TemplateDto> {
  assertCan(actor, "runbook.start");
  const { id, version } = parseInput(GetTemplateInput, input);
  const db = getDb();
  const row = await loadRow(db, id);
  const [tasks, versions] = await Promise.all([
    templateTasks(id, version ?? row.version, db),
    db
      .select({ version: runbookTemplateTasks.version, savedAt: sql<Date>`min(${runbookTemplateTasks.createdAt})`, n: count() })
      .from(runbookTemplateTasks)
      .where(eq(runbookTemplateTasks.templateId, id))
      .groupBy(runbookTemplateTasks.version)
      .orderBy(desc(runbookTemplateTasks.version)),
  ]);
  if (version && tasks.length === 0) throw new NotFound(`This template has no version ${version}`);
  return {
    ...toSummary(row, tasks.length),
    tasks,
    versions: versions.map((v) => ({ version: v.version, savedAt: new Date(v.savedAt).toISOString(), taskCount: Number(v.n) })),
  };
}

// ---------------------------------------------------------------------------
// Changing templates
// ---------------------------------------------------------------------------

export async function createTemplate(actor: Actor, input: z.input<typeof CreateTemplateInput>): Promise<TemplateDto> {
  assertCan(actor, "runbook_template.manage");
  const data = parseInput(CreateTemplateInput, input);
  const db = getDb();
  await checkTasks(db, data.tasks);
  const id = await db.transaction(async (tx) => {
    const [{ next }] = await tx.select({ next: sql<number>`coalesce(${max(runbookTemplates.position)}, -1)::int + 1` }).from(runbookTemplates);
    const [row] = await tx
      .insert(runbookTemplates)
      .values({ kind: data.kind, name: data.name, description: data.description ?? null, confidentialDefault: data.confidentialDefault, version: 1, position: next })
      .returning({ id: runbookTemplates.id });
    await insertTasks(tx, row.id, 1, data.tasks);
    await writeAdminEvent(tx, actor, {
      type: "runbook_template_created",
      entity: "runbook_template",
      entityId: row.id,
      newValue: { kind: data.kind, name: data.name, confidentialDefault: data.confidentialDefault, version: 1, tasks: data.tasks.map((t) => t.key) },
    });
    return row.id;
  });
  return getTemplate(actor, { id });
}

/**
 * Rename or describe a template, change its confidential default, or save a
 * new set of steps. New steps become the next version; running runbooks keep
 * the version they started with. Saving the same steps again keeps the version.
 */
export async function updateTemplate(actor: Actor, input: z.input<typeof UpdateTemplateInput>): Promise<TemplateDto> {
  assertCan(actor, "runbook_template.manage");
  const data = parseInput(UpdateTemplateInput, input);
  const db = getDb();
  if (data.tasks) await checkTasks(db, data.tasks);
  await db.transaction(async (tx) => {
    // Lock the row: two admins saving at once must get two versions, not a clash.
    const [before] = await tx.select().from(runbookTemplates).where(eq(runbookTemplates.id, data.id)).for("update");
    if (!before) throw new NotFound("There's no runbook template with this id");
    if (before.archivedAt) throw new Conflict("This template is archived. Restore it before editing.");

    let version = before.version;
    if (data.tasks) {
      const current = await templateTasks(before.id, before.version, tx);
      const next = data.tasks.map((t, position) => ({ ...t, ownerTeamId: t.ownerTeamId ?? null, ownerUserId: t.ownerUserId ?? null, ownerStakeholderRole: t.ownerStakeholderRole ?? null, dueTime: t.dueTime ?? null, position }));
      if (comparable(current) !== comparable(next)) {
        version = before.version + 1;
        await insertTasks(tx, before.id, version, data.tasks);
      }
    }
    const patch = {
      name: data.name ?? before.name,
      description: data.description === undefined ? before.description : (data.description ?? null),
      confidentialDefault: data.confidentialDefault ?? before.confidentialDefault,
      version,
    };
    const changed =
      patch.name !== before.name || patch.description !== before.description || patch.confidentialDefault !== before.confidentialDefault || version !== before.version;
    if (!changed) return;
    await tx.update(runbookTemplates).set(patch).where(eq(runbookTemplates.id, before.id));
    await writeAdminEvent(tx, actor, {
      type: "runbook_template_updated",
      entity: "runbook_template",
      entityId: before.id,
      oldValue: { name: before.name, description: before.description, confidentialDefault: before.confidentialDefault, version: before.version },
      newValue: { ...patch, ...(version !== before.version && { tasks: data.tasks!.map((t) => t.key) }) },
    });
  });
  return getTemplate(actor, { id: data.id });
}

/** Archive: no longer offered for new runbooks. Runbooks already started from it carry on. */
export async function archiveTemplate(actor: Actor, input: z.input<typeof Id>): Promise<TemplateDto> {
  assertCan(actor, "runbook_template.manage");
  const { id } = parseInput(Id, input);
  await getDb().transaction(async (tx) => {
    const row = await loadRow(tx, id);
    if (row.archivedAt) return;
    await tx.update(runbookTemplates).set({ archivedAt: new Date() }).where(eq(runbookTemplates.id, id));
    await writeAdminEvent(tx, actor, { type: "runbook_template_archived", entity: "runbook_template", entityId: id, meta: { name: row.name } });
  });
  return getTemplate(actor, { id });
}

export async function restoreTemplate(actor: Actor, input: z.input<typeof Id>): Promise<TemplateDto> {
  assertCan(actor, "runbook_template.manage");
  const { id } = parseInput(Id, input);
  await getDb().transaction(async (tx) => {
    const row = await loadRow(tx, id);
    if (!row.archivedAt) return;
    await tx.update(runbookTemplates).set({ archivedAt: null }).where(eq(runbookTemplates.id, id));
    await writeAdminEvent(tx, actor, { type: "runbook_template_restored", entity: "runbook_template", entityId: id, meta: { name: row.name } });
  });
  return getTemplate(actor, { id });
}
