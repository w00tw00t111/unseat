"use server";

// Server actions for /settings/sla. They pass input to the SLA service and
// turn its errors into messages; the rules live in lib/services/sla.ts
// (Rule 14).

import { refresh } from "next/cache";
import { requireAdmin } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as sla from "@/lib/services/sla";

export type SlaActionResult<T = undefined> =
  | { ok: true; message: string; data?: T }
  | { ok: false; message: string; issues: Record<string, string> };

function failure(err: unknown): { ok: false; message: string; issues: Record<string, string> } {
  if (err instanceof ValidationFailed) {
    return { ok: false, message: Object.values(err.issues)[0] ?? err.message, issues: err.issues };
  }
  if (err instanceof AppError) return { ok: false, message: err.message, issues: {} };
  throw err;
}

async function attempt<T>(work: () => Promise<SlaActionResult<T>>): Promise<SlaActionResult<T>> {
  try {
    const result = await work();
    refresh();
    return result;
  } catch (err) {
    return failure(err);
  }
}

export async function savePolicyAction(input: Parameters<typeof sla.savePolicy>[1]): Promise<SlaActionResult<sla.SlaPolicyDto>> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    const policy = await sla.savePolicy(actor, input);
    return { ok: true, message: input.id ? `Saved "${policy.name}". Open tickets were updated.` : `Added "${policy.name}"`, data: policy };
  });
}

export async function deletePolicyAction(id: string): Promise<SlaActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    await sla.deletePolicy(actor, { id });
    return { ok: true, message: "Policy deleted. Its tickets moved to the next matching policy." };
  });
}

export async function reorderPoliciesAction(ids: string[]): Promise<SlaActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    await sla.reorderPolicies(actor, { ids });
    return { ok: true, message: "Order saved" };
  });
}

export async function saveCalendarAction(input: Parameters<typeof sla.saveCalendar>[1]): Promise<SlaActionResult<sla.CalendarDto>> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    const calendar = await sla.saveCalendar(actor, input);
    return { ok: true, message: input.id ? `Saved "${calendar.name}". Open tickets were updated.` : `Added "${calendar.name}"`, data: calendar };
  });
}
