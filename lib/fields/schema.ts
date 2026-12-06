// Build a zod schema from the active custom field definitions.
//
// Custom field values live in the `custom` jsonb column, so Postgres can't
// check them. Every write goes through this schema instead (prod Section 11):
// the ticket service, the AI pipeline, workflows and (in v1.5) the REST API
// all get exactly the same rules.

import { z } from "zod";
import type { FIELD_TYPES } from "@/lib/db/schema/enums";
import { chainIssues, childRequirementApplies } from "./chain";

export type FieldType = (typeof FIELD_TYPES)[number];

/** The parts of a field definition the validator needs. */
export type FieldDefForSchema = {
  key: string;
  label: string;
  type: FieldType;
  options: { value: string; label: string; parent?: string }[];
  /** A dependent dropdown's parent field key (Make for Model). */
  dependsOn?: string | null;
  requiredToResolve?: boolean;
  archived?: boolean;
};

const MAX_TEXT = 500;
const MAX_PARAGRAPH = 10_000;

/** The zod type for one field's value (without "null to clear"). */
export function valueSchema(def: FieldDefForSchema): z.ZodType {
  const optionValues = def.options.map((o) => o.value);
  switch (def.type) {
    case "text":
      return z.string().trim().min(1).max(MAX_TEXT);
    case "paragraph":
      return z.string().trim().min(1).max(MAX_PARAGRAPH);
    case "number":
      return z.number().int();
    case "decimal":
      return z.number().finite();
    case "checkbox":
      return z.boolean();
    case "date":
      return z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").refine((v) => !Number.isNaN(Date.parse(v)), "Not a real date");
    case "url":
      return z.string().url().refine((v) => /^https?:\/\//i.test(v), "Use an http or https link");
    case "dropdown":
      return z.string().refine((v) => optionValues.includes(v), `Pick one of: ${optionValues.join(", ")}`);
    case "multiselect":
      return z
        .array(z.string().refine((v) => optionValues.includes(v), `Pick from: ${optionValues.join(", ")}`))
        .min(1)
        .refine((list) => new Set(list).size === list.length, "Each option only once");
    case "agent":
      return z.string().uuid();
  }
}

/**
 * Schema for a partial update of custom values: any subset of active fields,
 * each set to a valid value or to null (clear it). Unknown and archived keys
 * are rejected, so typos and stale forms can't write junk.
 */
export function buildCustomFieldSchema(defs: FieldDefForSchema[]) {
  const shape: Record<string, z.ZodType> = {};
  for (const def of defs) {
    if (def.archived) continue;
    shape[def.key] = valueSchema(def).nullable().optional();
  }
  return z.object(shape).strict();
}

/**
 * Schema for a ticket's complete custom values: each value valid on its own,
 * and dependent dropdowns valid as a chain (a Model only under its Make).
 * Used where the whole set is known; tickets.update merges a patch first.
 */
export function buildCustomValuesSchema(defs: FieldDefForSchema[]) {
  return buildCustomFieldSchema(defs).superRefine((values, ctx) => {
    for (const [key, message] of Object.entries(chainIssues(defs, values as Record<string, unknown>))) {
      ctx.addIssue({ code: "custom", path: [key], message });
    }
  });
}

/**
 * Fields flagged "required to resolve" that have no value yet. Returns their labels.
 * A dependent child only counts when its parent's value has child options.
 */
export function missingRequiredToResolve(defs: FieldDefForSchema[], custom: Record<string, unknown>): string[] {
  return defs
    .filter((d) => d.requiredToResolve && !d.archived)
    .filter((d) => childRequirementApplies(d, defs, custom))
    .filter((d) => {
      const value = custom[d.key];
      return value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
    })
    .map((d) => d.label);
}

/** Show a stored value as text: option labels for dropdowns, "Yes"/"No" for checkboxes. */
export function formatFieldValue(def: FieldDefForSchema, value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  const label = (v: unknown) => def.options.find((o) => o.value === v)?.label ?? String(v);
  if (def.type === "dropdown") return label(value);
  if (def.type === "multiselect" && Array.isArray(value)) return value.map(label).join(", ");
  if (def.type === "checkbox") return value ? "Yes" : "No";
  return String(value);
}
