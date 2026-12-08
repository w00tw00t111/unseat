"use server";

// Server actions for canned responses, used by the picker on the ticket page
// and by /canned-responses. They only pass input to the service and
// turn its errors into messages; who may do what lives in
// lib/services/canned-responses.ts and lib/auth/can.ts (Rule 14).

import { requireStaff } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as canned from "@/lib/services/canned-responses";
import type { CannedResponseDto, RenderResult } from "@/lib/canned/view";

export type CannedResult<T> = { ok: true; value: T; message: string } | { ok: false; message: string; issues: Record<string, string> };

async function attempt<T>(work: () => Promise<{ value: T; message?: string }>): Promise<CannedResult<T>> {
  try {
    const { value, message } = await work();
    return { ok: true, value, message: message ?? "" };
  } catch (err) {
    if (err instanceof ValidationFailed) return { ok: false, message: Object.values(err.issues)[0] ?? err.message, issues: err.issues };
    if (err instanceof AppError) return { ok: false, message: err.message, issues: {} };
    console.error("canned responses: action failed", err);
    return { ok: false, message: "Couldn't do that. Try again in a moment.", issues: {} };
  }
}

/** Every response this person can insert (the picker loads it when first opened). */
export async function listCannedAction(): Promise<CannedResult<CannedResponseDto[]>> {
  const { actor } = await requireStaff();
  return attempt(async () => ({ value: await canned.listForPicker(actor) }));
}

/** The settings page's list, archived ones included when asked. */
export async function listCannedForSettingsAction(includeArchived: boolean): Promise<CannedResult<CannedResponseDto[]>> {
  const { actor } = await requireStaff();
  return attempt(async () => ({ value: await canned.listForSettings(actor, { includeArchived }) }));
}

/** The response with this ticket's values filled in, for the preview and for inserting. */
export async function renderCannedAction(id: string, number: number): Promise<CannedResult<RenderResult>> {
  const { actor } = await requireStaff();
  return attempt(async () => ({ value: await canned.render(actor, { id, number }) }));
}

/** Counted after inserting, for "Recent". Failing to count never blocks the agent. */
export async function recordCannedUseAction(id: string): Promise<void> {
  const { actor } = await requireStaff();
  await canned.recordUse(actor, { id }).catch((err: unknown) => console.error("canned responses: couldn't count a use", err));
}

export type SaveCannedInput = {
  id?: string;
  title: string;
  category: string | null;
  shortcut: string | null;
  bodyHtml: string;
  useFor: CannedResponseDto["useFor"];
  /** Only for a new response. */
  scope?: CannedResponseDto["scope"];
  teamId?: string | null;
};

export async function saveCannedAction(input: SaveCannedInput): Promise<CannedResult<CannedResponseDto>> {
  const { actor } = await requireStaff();
  return attempt(async () => {
    const fields = { title: input.title, category: input.category, shortcut: input.shortcut, bodyHtml: input.bodyHtml, useFor: input.useFor };
    if (input.id) {
      const value = await canned.updateCanned(actor, { id: input.id, ...fields });
      return { value, message: `Saved "${value.title}"` };
    }
    const value = await canned.createCanned(actor, { ...fields, scope: input.scope ?? "personal", teamId: input.teamId ?? null });
    return { value, message: `Saved "${value.title}"` };
  });
}

export async function setCannedArchivedAction(id: string, archived: boolean): Promise<CannedResult<CannedResponseDto>> {
  const { actor } = await requireStaff();
  return attempt(async () => {
    const value = archived ? await canned.archiveCanned(actor, { id }) : await canned.restoreCanned(actor, { id });
    return { value, message: archived ? `Archived "${value.title}"` : `Restored "${value.title}"` };
  });
}

export async function setCannedFavoriteAction(id: string, favorite: boolean): Promise<CannedResult<CannedResponseDto>> {
  const { actor } = await requireStaff();
  return attempt(async () => ({ value: await canned.setFavorite(actor, { id, favorite }) }));
}

export async function suggestCannedAction(id: string, suggested: boolean): Promise<CannedResult<CannedResponseDto>> {
  const { actor } = await requireStaff();
  return attempt(async () => ({
    value: await canned.suggest(actor, { id, suggested }),
    message: suggested ? "Suggested to admins for sharing" : "Suggestion withdrawn",
  }));
}

export async function shareCannedAction(id: string, scope: "everyone" | "team", teamId: string | null): Promise<CannedResult<CannedResponseDto>> {
  const { actor } = await requireStaff();
  return attempt(async () => {
    const value = await canned.share(actor, { id, scope, teamId });
    return { value, message: `Shared with ${value.scope === "everyone" ? "everyone" : (value.teamLabel ?? "the department")}` };
  });
}
