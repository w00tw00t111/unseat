// SLA service: policies, business calendars and the SLA clocks on tickets.
//
// - Policies and calendars are edited by admins here (audited in admin_events).
// - syncSla (sla-engine.ts) keeps each ticket's due dates current; the
//   tickets and intake services call it inside every ticket change.
// - sweepSla (sla-sweep.ts) records warnings and breaches and sends the
//   escalation emails; only /api/internal/sweep calls it (Rule 5).
//
// Saving a policy or calendar recomputes open tickets: the first batch right
// away, the rest as an "sla.recompute" job the sweep drains.

import "server-only";
import { and, asc, eq, gt, max, ne, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { systemActor, type Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb } from "@/lib/db/client";
import { businessCalendars, fieldDefinitions, jobs, slaPolicies, tickets, users } from "@/lib/db/schema";
import { Conflict, NotFound, ValidationFailed } from "@/lib/errors";
import { writeAdminEvent } from "@/lib/settings";
import { CalendarSchema, HolidaySchema, WeeklyHoursSchema, isAlwaysOpen, parseCalendar, workingDayMinutes, type Holiday, type WeeklyHours } from "@/lib/sla/calendar";
import { EscalationsSchema, TargetsSchema, orderPolicies, parsePolicy, type Escalations, type Targets } from "@/lib/sla/policy";
import { ConditionsSchema, buildFieldCatalog, validateConditions, type Conditions } from "@/lib/workflows/conditions";
import { loadTeamNodes } from "./teams";
import { SLA_RECOMPUTE_JOB } from "./intake";
import { parseInput } from "./shared";
import { ensureDefaultPolicy, syncSla } from "./sla-engine";

export { ensureDefaultPolicy, syncSla } from "./sla-engine";
export { sweepSla, type SweepSlaInput, type SweepSlaResult } from "./sla-sweep";

// --- DTOs ---------------------------------------------------------------------

export type SlaPolicyDto = {
  id: string;
  name: string;
  position: number;
  enabled: boolean;
  isDefault: boolean;
  conditions: Conditions;
  targets: Targets;
  calendarId: string | null;
  escalations: Escalations;
  updatedAt: string;
};

export type CalendarDto = {
  id: string;
  name: string;
  timezone: string;
  weeklyHours: WeeklyHours;
  holidays: Holiday[];
  alwaysOpen: boolean;
  /** Length of one working day, for converting "days" in targets. */
  dayMinutes: number;
  updatedAt: string;
};

export type SlaSettingsDto = { policies: SlaPolicyDto[]; calendars: CalendarDto[] };

// --- Inputs -------------------------------------------------------------------

export const SavePolicyInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1, "Give the policy a name").max(80),
  enabled: z.boolean().default(true),
  conditions: z.unknown().default({}),
  targets: TargetsSchema,
  calendarId: z.uuid().nullable().default(null),
  escalations: EscalationsSchema.default(EscalationsSchema.parse({})),
});

export const ReorderPoliciesInput = z.object({ ids: z.array(z.uuid()).max(200) });
export const DeletePolicyInput = z.object({ id: z.uuid() });

export const SaveCalendarInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1, "Give the calendar a name").max(80),
  timezone: z.string(),
  weeklyHours: WeeklyHoursSchema,
  holidays: z.array(HolidaySchema).max(366).default([]),
});

// --- Reads --------------------------------------------------------------------

function toPolicyDto(row: typeof slaPolicies.$inferSelect): SlaPolicyDto {
  const p = parsePolicy(row);
  return {
    id: p.id,
    name: p.name,
    position: p.position,
    enabled: p.enabled,
    isDefault: p.isDefault,
    conditions: p.conditions,
    targets: p.targets,
    calendarId: p.calendarId,
    escalations: p.escalations,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toCalendarDto(row: typeof businessCalendars.$inferSelect): CalendarDto {
  const c = parseCalendar(row);
  return {
    id: row.id,
    name: row.name,
    timezone: c.timezone,
    weeklyHours: c.weeklyHours,
    holidays: c.holidays,
    alwaysOpen: isAlwaysOpen(c.weeklyHours),
    dayMinutes: workingDayMinutes(c.weeklyHours),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Every policy (in the order they're checked) and every calendar. */
export async function getSettings(actor: Actor): Promise<SlaSettingsDto> {
  assertCan(actor, "sla.manage");
  const db = getDb();
  await ensureDefaultPolicy(db);
  const [policyRows, calendarRows] = await Promise.all([
    db.select().from(slaPolicies),
    db.select().from(businessCalendars).orderBy(asc(businessCalendars.createdAt)),
  ]);
  return {
    policies: orderPolicies(policyRows.map(toPolicyDto)),
    calendars: calendarRows.map(toCalendarDto),
  };
}

// --- Policies -----------------------------------------------------------------

export async function savePolicy(actor: Actor, input: z.input<typeof SavePolicyInput>): Promise<SlaPolicyDto> {
  assertCan(actor, "sla.manage");
  const data = parseInput(SavePolicyInput, input);
  const db = getDb();
  await ensureDefaultPolicy(db);

  const saved = await db.transaction(async (tx) => {
    const existing = data.id ? (await tx.select().from(slaPolicies).where(eq(slaPolicies.id, data.id)))[0] : undefined;
    if (data.id && !existing) throw new NotFound("That SLA policy no longer exists");
    const isDefault = existing?.isDefault ?? false;

    // The default matches every ticket and can't be switched off.
    let conditions: Conditions = { all: [] };
    if (!isDefault) {
      const parsed = ConditionsSchema.safeParse(data.conditions);
      if (!parsed.success) throw new ValidationFailed({ conditions: parsed.error.issues[0]?.message ?? "Check the conditions" });
      const defs = await tx
        .select({ key: fieldDefinitions.key, label: fieldDefinitions.label, type: fieldDefinitions.type, options: fieldDefinitions.options, archivedAt: fieldDefinitions.archivedAt })
        .from(fieldDefinitions)
        .where(eq(fieldDefinitions.entity, "ticket"));
      // Departments too, so a Department condition is checked against real departments (with roll-up labels).
      const catalog = buildFieldCatalog(
        defs.map((d) => ({ ...d, options: Array.isArray(d.options) ? (d.options as { value: string; label: string }[]) : undefined, archived: d.archivedAt !== null })),
        await loadTeamNodes(tx),
      );
      const issues = validateConditions(parsed.data, catalog);
      if (issues.length) {
        throw new ValidationFailed(Object.fromEntries(issues.map((i) => [`conditions${i.path ? `.${i.path}` : ""}`, i.message])));
      }
      conditions = parsed.data;
    }

    if (data.calendarId) {
      const [cal] = await tx.select({ id: businessCalendars.id }).from(businessCalendars).where(eq(businessCalendars.id, data.calendarId));
      if (!cal) throw new ValidationFailed({ calendarId: "Pick a calendar" });
    }
    if (data.escalations.reassignToOnBreach) {
      const [person] = await tx.select({ role: users.role }).from(users).where(eq(users.id, data.escalations.reassignToOnBreach));
      if (!person || (person.role !== "agent" && person.role !== "admin")) {
        throw new ValidationFailed({ "escalations.reassignToOnBreach": "Pick an agent or admin" });
      }
    }
    const [sameName] = await tx
      .select({ id: slaPolicies.id })
      .from(slaPolicies)
      .where(and(sql`lower(${slaPolicies.name}) = lower(${data.name})`, data.id ? ne(slaPolicies.id, data.id) : undefined));
    if (sameName) throw new ValidationFailed({ name: "Another policy already has this name" });

    const values = {
      name: data.name,
      enabled: isDefault ? true : data.enabled,
      conditions,
      targets: data.targets,
      calendarId: data.calendarId,
      escalations: data.escalations,
    };
    let row: typeof slaPolicies.$inferSelect;
    if (existing) {
      [row] = await tx.update(slaPolicies).set(values).where(eq(slaPolicies.id, existing.id)).returning();
    } else {
      const [{ top }] = await tx.select({ top: max(slaPolicies.position) }).from(slaPolicies).where(eq(slaPolicies.isDefault, false));
      [row] = await tx.insert(slaPolicies).values({ ...values, position: (top ?? 0) + 1 }).returning();
    }
    await writeAdminEvent(tx, actor, {
      type: existing ? "sla_policy_updated" : "sla_policy_created",
      entity: "sla_policy",
      entityId: row.id,
      oldValue: existing ? toPolicyDto(existing) : null,
      newValue: toPolicyDto(row),
    });
    return row;
  });

  await recomputeOpenTickets(`policy:${saved.id}:${saved.updatedAt.toISOString()}`);
  return toPolicyDto(saved);
}

/** New order for the custom policies (the default always stays last). */
export async function reorderPolicies(actor: Actor, input: z.input<typeof ReorderPoliciesInput>): Promise<SlaPolicyDto[]> {
  assertCan(actor, "sla.manage");
  const { ids } = parseInput(ReorderPoliciesInput, input);
  const db = getDb();
  await db.transaction(async (tx) => {
    const rows = await tx.select({ id: slaPolicies.id, position: slaPolicies.position }).from(slaPolicies).where(eq(slaPolicies.isDefault, false));
    const known = new Set(rows.map((r) => r.id));
    if (ids.length !== known.size || ids.some((id) => !known.has(id))) {
      throw new Conflict("The policy list changed. Reload and try again.");
    }
    for (const [index, id] of ids.entries()) {
      await tx.update(slaPolicies).set({ position: index + 1 }).where(eq(slaPolicies.id, id));
    }
    await writeAdminEvent(tx, actor, {
      type: "sla_policies_reordered",
      entity: "sla_policy",
      oldValue: [...rows].sort((a, b) => a.position - b.position).map((r) => r.id),
      newValue: ids,
    });
  });
  await recomputeOpenTickets(`reorder:${ids.join(",")}:${Date.now()}`);
  return (await getSettings(actor)).policies;
}

/** Delete a custom policy. Its tickets move to whichever policy matches next. */
export async function deletePolicy(actor: Actor, input: z.input<typeof DeletePolicyInput>): Promise<void> {
  assertCan(actor, "sla.manage");
  const { id } = parseInput(DeletePolicyInput, input);
  const db = getDb();
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(slaPolicies).where(eq(slaPolicies.id, id));
    if (!row) throw new NotFound("That SLA policy no longer exists");
    if (row.isDefault) throw new Conflict("The default policy can't be deleted");
    await tx.delete(slaPolicies).where(eq(slaPolicies.id, id));
    await writeAdminEvent(tx, actor, { type: "sla_policy_deleted", entity: "sla_policy", entityId: id, oldValue: toPolicyDto(row) });
  });
  await recomputeOpenTickets(`delete:${id}`);
}

// --- Calendars ----------------------------------------------------------------

export async function saveCalendar(actor: Actor, input: z.input<typeof SaveCalendarInput>): Promise<CalendarDto> {
  assertCan(actor, "sla.manage");
  const data = parseInput(SaveCalendarInput, input);
  const calendar = parseInput(CalendarSchema, { timezone: data.timezone, weeklyHours: data.weeklyHours, holidays: data.holidays });
  // One entry per date, in order, so the editor and the math agree.
  const holidays = [...new Map(calendar.holidays.map((h) => [h.date, h])).values()].sort((a, b) => a.date.localeCompare(b.date));
  const db = getDb();
  const saved = await db.transaction(async (tx) => {
    const existing = data.id ? (await tx.select().from(businessCalendars).where(eq(businessCalendars.id, data.id)))[0] : undefined;
    if (data.id && !existing) throw new NotFound("That calendar no longer exists");
    const values = { name: data.name, timezone: calendar.timezone, weeklyHours: calendar.weeklyHours, holidays };
    const [row] = existing
      ? await tx.update(businessCalendars).set(values).where(eq(businessCalendars.id, existing.id)).returning()
      : await tx.insert(businessCalendars).values(values).returning();
    await writeAdminEvent(tx, actor, {
      type: existing ? "calendar_updated" : "calendar_created",
      entity: "calendar",
      entityId: row.id,
      oldValue: existing ? toCalendarDto(existing) : null,
      newValue: toCalendarDto(row),
    });
    return row;
  });
  await recomputeOpenTickets(`calendar:${saved.id}:${saved.updatedAt.toISOString()}`);
  return toCalendarDto(saved);
}

// --- Recompute ------------------------------------------------------------------

// Defined next to the job runner (intake.ts), which dispatches it here.
export { SLA_RECOMPUTE_JOB };

/** Tickets recomputed inside the admin's request; the rest go to a job. */
const SYNC_BATCH = 200;
/** Tickets per job run. */
const JOB_BATCH = 500;

const RecomputePayload = z.object({ key: z.string(), afterNumber: z.number().int().min(0) });

/** Recompute one batch of open tickets after `afterNumber`; queue the next batch if there's more. */
async function recomputeBatch(key: string, afterNumber: number, size: number): Promise<number> {
  const db = getDb();
  const batch = await db
    .select({ id: tickets.id, number: tickets.number })
    .from(tickets)
    .where(and(notInArray(tickets.status, ["resolved", "closed"]), gt(tickets.number, afterNumber)))
    .orderBy(asc(tickets.number))
    .limit(size + 1);
  const work = batch.slice(0, size);
  for (const t of work) {
    await db.transaction((tx) => syncSla(tx, systemActor(), t.id));
  }
  if (batch.length > size) {
    const last = work[work.length - 1].number;
    await db
      .insert(jobs)
      .values({ type: SLA_RECOMPUTE_JOB, payload: { key, afterNumber: last }, idempotencyKey: `${SLA_RECOMPUTE_JOB}:${key}:${last}` })
      .onConflictDoNothing({ target: jobs.idempotencyKey });
  }
  return work.length;
}

/** After a policy or calendar change: recompute the first open tickets now, queue the rest. */
export async function recomputeOpenTickets(key: string): Promise<number> {
  return recomputeBatch(key, 0, SYNC_BATCH);
}

/** Job handler for "sla.recompute" (run by the job runner, retried by the sweep). */
export async function runSlaRecomputeJob(payload: unknown): Promise<"done"> {
  const { key, afterNumber } = RecomputePayload.parse(payload);
  await recomputeBatch(key, afterNumber, JOB_BATCH);
  return "done";
}
