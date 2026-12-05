"use server";

// Server actions for /settings/workflows. They only pass input to the
// workflows service and turn its errors into messages; the rules live in
// lib/services/workflows.ts (Rule 14).

import { refresh } from "next/cache";
import { requireAdmin } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as workflows from "@/lib/services/workflows";

export type WorkflowActionResult =
  | { ok: true; message: string; workflow?: workflows.WorkflowDto }
  | { ok: false; message: string; issues: Record<string, string> };

function failure(err: unknown): WorkflowActionResult {
  if (err instanceof ValidationFailed) {
    const count = Object.keys(err.issues).length;
    return { ok: false, message: count === 1 ? "Fix the highlighted part." : `Fix the ${count} highlighted parts.`, issues: err.issues };
  }
  if (err instanceof AppError) return { ok: false, message: err.message, issues: {} };
  throw err;
}

async function attempt(work: () => Promise<WorkflowActionResult>): Promise<WorkflowActionResult> {
  try {
    const result = await work();
    refresh();
    return result;
  } catch (err) {
    return failure(err);
  }
}

export async function saveWorkflowAction(input: Parameters<typeof workflows.save>[1]): Promise<WorkflowActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    const workflow = await workflows.save(actor, input);
    return { ok: true, message: input.id ? `Saved "${workflow.name}"` : `Created "${workflow.name}"`, workflow };
  });
}

export async function setWorkflowEnabledAction(id: string, enabled: boolean): Promise<WorkflowActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    const workflow = await workflows.setEnabled(actor, { id, enabled });
    return { ok: true, message: `${enabled ? "Turned on" : "Turned off"} "${workflow.name}"`, workflow };
  });
}

export async function reorderWorkflowsAction(ids: string[]): Promise<WorkflowActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    await workflows.reorder(actor, { ids });
    return { ok: true, message: "Saved the new order" };
  });
}

export async function deleteWorkflowAction(id: string): Promise<WorkflowActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    await workflows.remove(actor, { id });
    return { ok: true, message: "Deleted the rule. Ticket timelines keep their history." };
  });
}

export type DryRunActionResult = { ok: true; result: workflows.DryRunResult } | { ok: false; message: string; issues: Record<string, string> };

export async function dryRunWorkflowAction(conditions: unknown): Promise<DryRunActionResult> {
  const { actor } = await requireAdmin();
  try {
    return { ok: true, result: await workflows.dryRun(actor, { conditions }) };
  } catch (err) {
    const f = failure(err);
    return f.ok ? { ok: false, message: "Dry run failed", issues: {} } : f;
  }
}
