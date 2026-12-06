"use server";

// Server actions for the inbox filter bar: save the current filters as a
// view, or update the view they started from. Each one only turns UI input
// into a service call; the rules (who may share, which fields exist) live in
// lib/services/views.ts (Rule 14).

import { refresh } from "next/cache";
import { requireStaff } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as views from "@/lib/services/views";
import type { Conditions } from "@/lib/workflows/conditions";

export type ViewActionResult =
  | { ok: true; message: string; viewId: string }
  | { ok: false; message: string; issues: Record<string, string> };

function failure(err: unknown): ViewActionResult {
  if (err instanceof ValidationFailed) {
    const first = Object.values(err.issues)[0];
    return { ok: false, message: first ?? err.message, issues: err.issues };
  }
  if (err instanceof AppError) return { ok: false, message: err.message, issues: {} };
  throw err;
}

/** "Save view": a new view from the current filters. `shared` (Everyone) is for admins. */
export async function saveViewAction(input: { name: string; conditions: Conditions; shared: boolean; sort?: views.ViewSort }): Promise<ViewActionResult> {
  const { actor } = await requireStaff();
  try {
    const view = await views.createView(actor, input);
    refresh();
    return { ok: true, message: `Saved "${view.name}"`, viewId: view.id };
  } catch (err) {
    return failure(err);
  }
}

/** "Update view": the view the filters started from now holds the current filters. */
export async function updateViewAction(input: { id: string; conditions: Conditions }): Promise<ViewActionResult> {
  const { actor } = await requireStaff();
  try {
    const view = await views.updateView(actor, input);
    refresh();
    return { ok: true, message: `Updated "${view.name}"`, viewId: view.id };
  } catch (err) {
    return failure(err);
  }
}
