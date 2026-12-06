"use server";

// Server actions for /settings/runbooks. They only pass input to the
// runbook template and intake services and turn their errors into messages;
// the rules (versions, step checks, the audit log, tokens) live in
// lib/services/runbook-templates.ts and lib/services/runbook-intake.ts (Rule 14).

import { refresh } from "next/cache";
import { requireAdmin } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as intake from "@/lib/services/runbook-intake";
import * as templates from "@/lib/services/runbook-templates";

export type RunbookSettingsResult<T = undefined> =
  | { ok: true; message: string; data: T }
  | { ok: false; message: string; issues: Record<string, string> };

async function attempt<T>(work: () => Promise<{ message: string; data: T }>): Promise<RunbookSettingsResult<T>> {
  try {
    const { message, data } = await work();
    refresh();
    return { ok: true, message, data };
  } catch (err) {
    if (err instanceof ValidationFailed) {
      const count = Object.keys(err.issues).length;
      return { ok: false, message: count > 1 ? `Fix the ${count} highlighted problems, then save again.` : (Object.values(err.issues)[0] ?? err.message), issues: err.issues };
    }
    if (err instanceof AppError) return { ok: false, message: err.message, issues: {} };
    console.error("settings: runbook change failed", err);
    return { ok: false, message: "Couldn't save that. Try again in a moment.", issues: {} };
  }
}

export type SaveTemplateInput = {
  id?: string;
  kind: "onboarding" | "offboarding";
  name: string;
  description: string | null;
  confidentialDefault: boolean;
  tasks: templates.TemplateTaskInput[];
};

export async function saveTemplateAction(input: SaveTemplateInput): Promise<RunbookSettingsResult<{ id: string; version: number }>> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    if (input.id) {
      const before = await templates.getTemplate(actor, { id: input.id });
      const saved = await templates.updateTemplate(actor, {
        id: input.id,
        name: input.name,
        description: input.description,
        confidentialDefault: input.confidentialDefault,
        tasks: input.tasks,
      });
      const message = saved.version !== before.version ? `Saved as version ${saved.version}. Runbooks already running keep the steps they started with.` : "Saved";
      return { message, data: { id: saved.id, version: saved.version } };
    }
    const saved = await templates.createTemplate(actor, input);
    return { message: `Created "${saved.name}"`, data: { id: saved.id, version: saved.version } };
  });
}

export async function archiveTemplateAction(id: string): Promise<RunbookSettingsResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => ({ message: `Archived "${(await templates.archiveTemplate(actor, { id })).name}"`, data: undefined }));
}

export async function restoreTemplateAction(id: string): Promise<RunbookSettingsResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => ({ message: `Restored "${(await templates.restoreTemplate(actor, { id })).name}"`, data: undefined }));
}

export async function createIntakeLinkAction(input: {
  name: string;
  kinds: ("onboarding" | "offboarding")[];
  defaultTemplateIds: Partial<Record<"onboarding" | "offboarding", string>>;
}): Promise<RunbookSettingsResult<{ path: string }>> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    const { link, path } = await intake.createIntakeLink(actor, input);
    return { message: `Made "${link.name}"`, data: { path } };
  });
}

export async function revokeIntakeLinkAction(id: string): Promise<RunbookSettingsResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    await intake.revokeIntakeLink(actor, { id });
    return { message: "Revoked. The link stopped working.", data: undefined };
  });
}
