"use server";

// Server actions for /tickets/views (Manage views). They pass input to the
// views service and turn its errors into messages (Rule 14).

import { refresh } from "next/cache";
import { requireStaff } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as views from "@/lib/services/views";

export type ViewActionResult = { ok: true; message: string } | { ok: false; message: string };

async function attempt(message: string, work: () => Promise<unknown>): Promise<ViewActionResult> {
  try {
    await work();
    // The sidebar shows the same views, so it re-renders too.
    refresh();
    return { ok: true, message };
  } catch (err) {
    if (err instanceof ValidationFailed) return { ok: false, message: Object.values(err.issues)[0] ?? err.message };
    if (err instanceof AppError) return { ok: false, message: err.message };
    throw err;
  }
}

export async function reorderMyViewsAction(ids: string[]) {
  const { actor } = await requireStaff();
  return attempt("Saved your order", () => views.reorderViews(actor, { ids, scope: "mine" }));
}

export async function reorderTeamViewsAction(ids: string[]) {
  const { actor } = await requireStaff();
  return attempt("Saved this as everyone's order. People who haven't arranged their own see it now.", () => views.reorderViews(actor, { ids, scope: "team" }));
}

export async function setViewHiddenAction(viewId: string, hidden: boolean) {
  const { actor } = await requireStaff();
  return attempt(hidden ? "Hidden from your sidebar" : "Shown in your sidebar", () => views.setViewPrefs(actor, { viewId, hidden }));
}

export async function setDefaultViewAction(viewId: string, isDefault: boolean) {
  const { actor } = await requireStaff();
  return attempt(isDefault ? "Tickets opens this view first" : "Tickets opens your first view", () => views.setViewPrefs(actor, { viewId, isDefault }));
}

export async function renameViewAction(id: string, name: string) {
  const { actor } = await requireStaff();
  return attempt("Renamed the view", () => views.updateView(actor, { id, name }));
}

export async function deleteViewAction(id: string) {
  const { actor } = await requireStaff();
  return attempt("Deleted the view", () => views.deleteView(actor, { id }));
}

export async function setViewVisibilityAction(id: string, visibility: "private" | "shared") {
  const { actor } = await requireStaff();
  return attempt(visibility === "shared" ? "Shared with everyone" : "Made private to its creator", () => views.setViewVisibility(actor, { id, visibility }));
}

export async function copyViewAction(id: string) {
  const { actor } = await requireStaff();
  return attempt("Saved a copy as your own view", () => views.copyView(actor, { id }));
}
