"use server";

// Server actions for /settings/fields. They only pass input to the fields
// service and turn its errors into messages; the rules live in
// lib/services/fields.ts (Rule 14).

import { refresh } from "next/cache";
import { requireAdmin } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as fields from "@/lib/services/fields";

export type FieldActionResult =
  | { ok: true; message: string; field?: fields.FieldDefinitionDto }
  | { ok: false; message: string; issues: Record<string, string> };

function failure(err: unknown): FieldActionResult {
  if (err instanceof ValidationFailed) {
    return { ok: false, message: Object.values(err.issues)[0] ?? err.message, issues: err.issues };
  }
  if (err instanceof AppError) return { ok: false, message: err.message, issues: {} };
  throw err;
}

async function attempt(work: () => Promise<FieldActionResult>): Promise<FieldActionResult> {
  try {
    const result = await work();
    refresh();
    return result;
  } catch (err) {
    return failure(err);
  }
}

export async function saveFieldAction(input: Parameters<typeof fields.save>[1]): Promise<FieldActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    const field = await fields.save(actor, input);
    return { ok: true, message: input.id ? `Saved "${field.label}"` : `Added "${field.label}"`, field };
  });
}

export async function archiveFieldAction(id: string, label: string): Promise<FieldActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    await fields.archive(actor, { id });
    return { ok: true, message: `Archived "${label}". Its values stay on old tickets.` };
  });
}

export async function restoreFieldAction(id: string): Promise<FieldActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    const field = await fields.restore(actor, { id });
    return { ok: true, message: `Restored "${field.label}"`, field };
  });
}

export async function reorderFieldsAction(ids: string[]): Promise<FieldActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    await fields.reorder(actor, { ids });
    return { ok: true, message: "Order saved" };
  });
}
