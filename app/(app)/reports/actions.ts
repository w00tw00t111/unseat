"use server";

// Server actions for saved reports and dashboards. They pass input to the
// service and turn its errors into messages; who may do what is decided in
// lib/services/reports-saved.ts and lib/auth/can.ts (Rule 14).

import { refresh } from "next/cache";
import { requireStaff } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as saved from "@/lib/services/reports-saved";

export type ReportActionResult<T = undefined> =
  | { ok: true; message: string; data: T }
  | { ok: false; message: string; issues: Record<string, string> };

function failure(err: unknown): { ok: false; message: string; issues: Record<string, string> } {
  if (err instanceof ValidationFailed) {
    const first = Object.values(err.issues)[0];
    return { ok: false, message: first ?? "Check the highlighted fields.", issues: err.issues };
  }
  if (err instanceof AppError) return { ok: false, message: err.message, issues: {} };
  throw err;
}

async function attempt<T>(message: string | ((data: T) => string), work: () => Promise<T>): Promise<ReportActionResult<T>> {
  try {
    const data = await work();
    refresh();
    return { ok: true, message: typeof message === "string" ? message : message(data), data };
  } catch (err) {
    return failure(err);
  }
}

// Reports ------------------------------------------------------------------

export async function createReportAction(input: Parameters<typeof saved.createReport>[1]) {
  const { actor } = await requireStaff();
  return attempt((r: saved.SavedReportDto) => `Saved "${r.name}"`, () => saved.createReport(actor, input));
}

export async function updateReportAction(input: Parameters<typeof saved.updateReport>[1]) {
  const { actor } = await requireStaff();
  return attempt((r: saved.SavedReportDto) => `Saved "${r.name}"`, () => saved.updateReport(actor, input));
}

export async function copyReportAction(input: Parameters<typeof saved.copyReport>[1]) {
  const { actor } = await requireStaff();
  return attempt((r: saved.SavedReportDto) => `Saved your copy, "${r.name}"`, () => saved.copyReport(actor, input));
}

export async function deleteReportAction(id: string) {
  const { actor } = await requireStaff();
  return attempt("Deleted the report", () => saved.deleteReport(actor, { id }));
}

export async function setReportVisibilityAction(id: string, visibility: "private" | "shared") {
  const { actor } = await requireStaff();
  return attempt(
    (r: saved.SavedReportDto) => (visibility === "shared" ? `Shared "${r.name}" with everyone` : `"${r.name}" is private to ${r.createdBy.name} again`),
    () => saved.setReportVisibility(actor, { id, visibility }),
  );
}

/** Pins a report to a dashboard, making the dashboard first when asked to. */
export async function pinReportAction(input: { reportId: string; dashboardId?: string; newDashboardName?: string }) {
  const { actor } = await requireStaff();
  return attempt(
    (d: saved.DashboardDto) => `Pinned to "${d.name}"`,
    async () => {
      const dashboardId = input.dashboardId ?? (await saved.createDashboard(actor, { name: input.newDashboardName ?? "" })).id;
      return saved.addTile(actor, { dashboardId, reportId: input.reportId });
    },
  );
}

// Dashboards ---------------------------------------------------------------

export async function createDashboardAction(input: Parameters<typeof saved.createDashboard>[1]) {
  const { actor } = await requireStaff();
  return attempt((d: saved.DashboardDto) => `Made "${d.name}"`, () => saved.createDashboard(actor, input));
}

export async function updateDashboardAction(input: Parameters<typeof saved.updateDashboard>[1]) {
  const { actor } = await requireStaff();
  return attempt((d: saved.DashboardDto) => `Saved "${d.name}"`, () => saved.updateDashboard(actor, input));
}

export async function copyDashboardAction(id: string) {
  const { actor } = await requireStaff();
  return attempt((d: saved.DashboardDto) => `Saved your copy, "${d.name}"`, () => saved.copyDashboard(actor, { id }));
}

export async function deleteDashboardAction(id: string) {
  const { actor } = await requireStaff();
  return attempt("Deleted the dashboard", () => saved.deleteDashboard(actor, { id }));
}

export async function setDashboardVisibilityAction(id: string, visibility: "private" | "shared") {
  const { actor } = await requireStaff();
  return attempt(
    (d: saved.DashboardDto) => (visibility === "shared" ? `Shared "${d.name}" with everyone` : `"${d.name}" is private to ${d.createdBy.name} again`),
    () => saved.setDashboardVisibility(actor, { id, visibility }),
  );
}

export async function updateTileAction(input: Parameters<typeof saved.updateTile>[1]) {
  const { actor } = await requireStaff();
  return attempt(input.move ? "Moved the tile" : "Resized the tile", () => saved.updateTile(actor, input));
}

export async function removeTileAction(id: string) {
  const { actor } = await requireStaff();
  return attempt("Took the report off the dashboard", () => saved.removeTile(actor, { id }));
}
