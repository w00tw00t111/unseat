// Custom field service: the admin-defined fields on tickets (and later users).
//
// Rules that keep stored data meaningful:
// - A field's key is made from its label once, on create, and never changes.
//   It's what tickets.custom, filters, reports and workflows refer to.
// - A field's type never changes. Changing "dropdown" to "number" would make
//   every stored value wrong; archive the field and make a new one instead.
// - Option values never change either (labels can be renamed), and an option
//   that tickets still use can't be removed.
// - Fields are archived, never deleted, so old tickets keep their history.
// Every change is recorded in admin_events.

import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb } from "@/lib/db/client";
import { fieldDefinitions, tickets } from "@/lib/db/schema";
import { FIELD_ENTITIES, FIELD_TYPES } from "@/lib/db/schema/enums";
import { NotFound, ValidationFailed } from "@/lib/errors";
import { slugifyFieldKey, uniqueFieldKey } from "@/lib/fields/slug";
import { writeAdminEvent } from "@/lib/settings";
import { parseInput } from "./shared";

export { seedDemoFields } from "./fields-demo";

export type FieldDefinitionDto = {
  id: string;
  entity: (typeof FIELD_ENTITIES)[number];
  key: string;
  label: string;
  description: string | null;
  type: (typeof FIELD_TYPES)[number];
  options: { value: string; label: string }[];
  requiredForAgents: boolean;
  requiredToResolve: boolean;
  visibleToRequester: boolean;
  editableByRequester: boolean;
  aiFillable: boolean;
  position: number;
  archived: boolean;
};

/** Types whose values come from the field's option list. */
const OPTION_TYPES = new Set<string>(["dropdown", "multiselect"]);

export const ListFieldsInput = z.object({
  entity: z.enum(FIELD_ENTITIES).default("ticket"),
  includeArchived: z.boolean().default(false),
});

export const SaveFieldInput = z.object({
  /** Leave out to create a field. */
  id: z.string().uuid().optional(),
  entity: z.enum(FIELD_ENTITIES).default("ticket"),
  label: z.string().trim().min(1, "Give the field a name").max(100),
  /** Shown to agents, and to the AI so it can fill the field well. */
  description: z.string().trim().max(500).optional(),
  type: z.enum(FIELD_TYPES),
  /** For dropdown and multi-select. Leave value out on new options; it's made from the label. */
  options: z
    .array(z.object({ value: z.string().trim().min(1).max(60).optional(), label: z.string().trim().min(1, "Options need a name").max(100) }))
    .max(200)
    .default([]),
  requiredForAgents: z.boolean().default(false),
  requiredToResolve: z.boolean().default(false),
  visibleToRequester: z.boolean().default(false),
  editableByRequester: z.boolean().default(false),
  aiFillable: z.boolean().default(false),
});

export const ArchiveFieldInput = z.object({ id: z.string().uuid() });
export const RestoreFieldInput = z.object({ id: z.string().uuid() });
/** Every field id of one entity, in the new order. */
export const ReorderFieldInput = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) });

type Row = typeof fieldDefinitions.$inferSelect;

function toDto(row: Row): FieldDefinitionDto {
  return {
    id: row.id,
    entity: row.entity,
    key: row.key,
    label: row.label,
    description: row.description,
    type: row.type,
    options: row.options,
    requiredForAgents: row.requiredForAgents,
    requiredToResolve: row.requiredToResolve,
    visibleToRequester: row.visibleToRequester,
    editableByRequester: row.editableByRequester,
    aiFillable: row.aiFillable,
    position: row.position,
    archived: row.archivedAt !== null,
  };
}

export async function list(actor: Actor, input: z.input<typeof ListFieldsInput>): Promise<FieldDefinitionDto[]> {
  assertCan(actor, "fields.read");
  const { entity, includeArchived } = parseInput(ListFieldsInput, input);
  const rows = await getDb()
    .select()
    .from(fieldDefinitions)
    .where(and(eq(fieldDefinitions.entity, entity), includeArchived ? undefined : sql`${fieldDefinitions.archivedAt} is null`))
    .orderBy(asc(fieldDefinitions.position), asc(fieldDefinitions.createdAt));
  return rows.map(toDto);
}

/**
 * Final option list: existing values are kept as they are, new options get
 * a value made from their label (unique within the field).
 */
function resolveOptions(input: { value?: string; label: string }[], existing: { value: string }[]) {
  const known = new Set(existing.map((o) => o.value));
  const taken = new Set(input.flatMap((o) => (o.value && known.has(o.value) ? [o.value] : [])));
  const options: { value: string; label: string }[] = [];
  for (const option of input) {
    if (option.value && known.has(option.value)) {
      options.push({ value: option.value, label: option.label });
      continue;
    }
    const value = uniqueFieldKey(slugifyFieldKey(option.label), taken);
    taken.add(value);
    options.push({ value, label: option.label });
  }
  return options;
}

/** How many tickets store this option for this field. */
async function ticketsUsingOption(db: ReturnType<typeof getDb>, key: string, type: string, value: string): Promise<number> {
  const used =
    type === "multiselect"
      ? sql`coalesce(${tickets.custom} -> ${key}, '[]'::jsonb) ? ${value}`
      : sql`${tickets.custom} ->> ${key} = ${value}`;
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(tickets).where(used);
  return row?.n ?? 0;
}

export async function save(actor: Actor, input: z.input<typeof SaveFieldInput>): Promise<FieldDefinitionDto> {
  assertCan(actor, "fields.manage");
  const data = parseInput(SaveFieldInput, input);
  const db = getDb();

  return db.transaction(async (tx) => {
    const siblings = await tx.select().from(fieldDefinitions).where(eq(fieldDefinitions.entity, data.entity));
    const before = data.id ? siblings.find((f) => f.id === data.id) : undefined;
    if (data.id && !before) throw new NotFound("Field not found");

    const issues: Record<string, string> = {};
    if (before && before.type !== data.type) {
      issues.type = "A field's type can't change. Archive it and add a new field instead.";
    }
    const sameLabel = siblings.find(
      (f) => f.id !== data.id && f.archivedAt === null && f.label.toLowerCase() === data.label.toLowerCase(),
    );
    if (sameLabel) issues.label = "Another field already has this name";

    const usesOptions = OPTION_TYPES.has(data.type);
    const options = usesOptions ? resolveOptions(data.options, before?.options ?? []) : [];
    if (usesOptions && options.length === 0) issues.options = "Add at least one option";
    const labels = options.map((o) => o.label.toLowerCase());
    if (new Set(labels).size !== labels.length) issues.options = "Two options have the same name";

    // An option that tickets still use can't disappear: their values would point at nothing.
    if (before && usesOptions) {
      const kept = new Set(options.map((o) => o.value));
      for (const removed of before.options.filter((o) => !kept.has(o.value))) {
        const n = await ticketsUsingOption(db, before.key, before.type, removed.value);
        if (n > 0) {
          issues.options = `${n} ticket${n === 1 ? " uses" : "s use"} "${removed.label}", so it can't be removed. Rename it instead.`;
          break;
        }
      }
    }
    if (Object.keys(issues).length) throw new ValidationFailed(issues);

    const values = {
      label: data.label,
      description: data.description || null,
      options,
      requiredForAgents: data.requiredForAgents,
      requiredToResolve: data.requiredToResolve,
      // Requesters can't edit what they can't see.
      visibleToRequester: data.visibleToRequester || data.editableByRequester,
      editableByRequester: data.editableByRequester,
      aiFillable: data.aiFillable,
    };

    if (before) {
      const [row] = await tx
        .update(fieldDefinitions)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(fieldDefinitions.id, before.id))
        .returning();
      await writeAdminEvent(tx, actor, {
        type: "field_updated",
        entity: "field",
        entityId: row.id,
        oldValue: toDto(before),
        newValue: toDto(row),
      });
      return toDto(row);
    }

    // The key is made once, from the label, and checked against every key
    // ever used (archived fields too), so old data never changes meaning.
    const key = uniqueFieldKey(slugifyFieldKey(data.label), siblings.map((f) => f.key));
    const position = siblings.reduce((max, f) => Math.max(max, f.position + 1), 0);
    const [row] = await tx
      .insert(fieldDefinitions)
      .values({ ...values, entity: data.entity, key, type: data.type, position })
      .returning();
    await writeAdminEvent(tx, actor, { type: "field_created", entity: "field", entityId: row.id, newValue: toDto(row) });
    return toDto(row);
  });
}

async function setArchived(actor: Actor, id: string, archived: boolean): Promise<FieldDefinitionDto> {
  assertCan(actor, "fields.manage");
  return getDb().transaction(async (tx) => {
    const [before] = await tx.select().from(fieldDefinitions).where(eq(fieldDefinitions.id, id));
    if (!before) throw new NotFound("Field not found");
    if ((before.archivedAt !== null) === archived) return toDto(before); // already there; nothing to record

    if (!archived) {
      const clash = await tx
        .select({ id: fieldDefinitions.id })
        .from(fieldDefinitions)
        .where(
          and(
            eq(fieldDefinitions.entity, before.entity),
            sql`${fieldDefinitions.archivedAt} is null`,
            sql`lower(${fieldDefinitions.label}) = lower(${before.label})`,
          ),
        );
      if (clash.length) throw new ValidationFailed({ label: "An active field already has this name. Rename one first." });
    }

    const [row] = await tx
      .update(fieldDefinitions)
      .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
      .where(eq(fieldDefinitions.id, id))
      .returning();
    await writeAdminEvent(tx, actor, {
      type: archived ? "field_archived" : "field_restored",
      entity: "field",
      entityId: id,
      meta: { key: row.key, label: row.label },
    });
    return toDto(row);
  });
}

/** Hide a field from tickets and forms. Stored values stay, for history and reports. */
export async function archive(actor: Actor, input: z.input<typeof ArchiveFieldInput>): Promise<void> {
  const { id } = parseInput(ArchiveFieldInput, input);
  await setArchived(actor, id, true);
}

/** Bring an archived field back, with its old values. */
export async function restore(actor: Actor, input: z.input<typeof RestoreFieldInput>): Promise<FieldDefinitionDto> {
  const { id } = parseInput(RestoreFieldInput, input);
  return setArchived(actor, id, false);
}

/** Set the display order: position = index in the list. */
export async function reorder(actor: Actor, input: z.input<typeof ReorderFieldInput>): Promise<FieldDefinitionDto[]> {
  assertCan(actor, "fields.manage");
  const { ids } = parseInput(ReorderFieldInput, input);
  if (new Set(ids).size !== ids.length) throw new ValidationFailed({ ids: "A field is listed twice" });

  return getDb().transaction(async (tx) => {
    const rows = await tx.select().from(fieldDefinitions);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const missing = ids.find((id) => !byId.has(id));
    if (missing) throw new NotFound("Field not found");
    const entity = byId.get(ids[0])!.entity;
    if (ids.some((id) => byId.get(id)!.entity !== entity)) throw new ValidationFailed({ ids: "Fields must all be on the same record type" });

    const before = ids.map((id) => byId.get(id)!).sort((a, b) => a.position - b.position).map((r) => r.key);
    const updated: Row[] = [];
    for (const [index, id] of ids.entries()) {
      const [row] = await tx
        .update(fieldDefinitions)
        .set({ position: index, updatedAt: new Date() })
        .where(eq(fieldDefinitions.id, id))
        .returning();
      updated.push(row);
    }
    await writeAdminEvent(tx, actor, {
      type: "fields_reordered",
      entity: "field",
      oldValue: before,
      newValue: updated.map((r) => r.key),
    });
    return updated.map(toDto);
  });
}
