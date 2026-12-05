"use server";

// Server actions for /reports/wallboards (admins). They pass input to the
// wallboards service and turn its errors into messages (Rule 14).

import { refresh } from "next/cache";
import { requireAdmin } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as wallboards from "@/lib/services/wallboards";

export type WallboardActionResult<T = undefined> =
  | { ok: true; message: string; data: T }
  | { ok: false; message: string; issues: Record<string, string> };

async function attempt<T>(message: string, work: () => Promise<T>): Promise<WallboardActionResult<T>> {
  try {
    const data = await work();
    refresh();
    return { ok: true, message, data };
  } catch (err) {
    if (err instanceof ValidationFailed) return { ok: false, message: Object.values(err.issues)[0] ?? err.message, issues: err.issues };
    if (err instanceof AppError) return { ok: false, message: err.message, issues: {} };
    throw err;
  }
}

/** The link's path; the page adds the site address it's open on. */
const linkPath = (token: string) => `/wall/${token}`;

export async function createWallboardAction(input: Parameters<typeof wallboards.createWallboard>[1]) {
  const { actor } = await requireAdmin();
  return attempt("Made the wallboard", async () => {
    const { wallboard, token } = await wallboards.createWallboard(actor, input);
    return { wallboard, path: linkPath(token) };
  });
}

export async function updateWallboardAction(input: Parameters<typeof wallboards.updateWallboard>[1]) {
  const { actor } = await requireAdmin();
  return attempt("Saved the wallboard", () => wallboards.updateWallboard(actor, input));
}

export async function rotateWallboardLinkAction(id: string) {
  const { actor } = await requireAdmin();
  return attempt("Made a new link. The old one has stopped working.", async () => {
    const { wallboard, token } = await wallboards.rotateWallboardLink(actor, { id });
    return { wallboard, path: linkPath(token) };
  });
}

export async function revokeWallboardAction(id: string) {
  const { actor } = await requireAdmin();
  return attempt("Turned the link off", () => wallboards.revokeWallboard(actor, { id }));
}

export async function deleteWallboardAction(id: string) {
  const { actor } = await requireAdmin();
  return attempt("Deleted the wallboard", () => wallboards.deleteWallboard(actor, { id }));
}
