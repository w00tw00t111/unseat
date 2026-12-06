"use server";

// Server actions for /settings/departments. They only pass input to the
// teams service and turn its errors into messages; the rules (depth, loops,
// archiving, the audit log) live in lib/services/teams.ts (Rule 14).

import { refresh } from "next/cache";
import { requireAdmin } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as teams from "@/lib/services/teams";

export type DepartmentActionResult = { ok: true; message: string } | { ok: false; message: string; issues: Record<string, string> };

async function attempt(work: () => Promise<string>): Promise<DepartmentActionResult> {
  try {
    const message = await work();
    refresh();
    return { ok: true, message };
  } catch (err) {
    if (err instanceof ValidationFailed) return { ok: false, message: Object.values(err.issues)[0] ?? err.message, issues: err.issues };
    if (err instanceof AppError) return { ok: false, message: err.message, issues: {} };
    console.error("settings: department change failed", err);
    return { ok: false, message: "Couldn't save that. Try again in a moment.", issues: {} };
  }
}

export async function saveDepartmentAction(input: { id?: string; name: string; parentId: string | null }): Promise<DepartmentActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    if (input.id) {
      const team = await teams.updateTeam(actor, { id: input.id, name: input.name, parentId: input.parentId });
      return `Saved "${team.name}"`;
    }
    const team = await teams.createTeam(actor, { name: input.name, parentId: input.parentId });
    return `Added "${team.name}"`;
  });
}

export async function setDefaultDepartmentAction(id: string): Promise<DepartmentActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => `New tickets now go to "${(await teams.setDefaultTeam(actor, { id })).name}"`);
}

export async function archiveDepartmentAction(id: string): Promise<DepartmentActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => `Archived "${(await teams.archiveTeam(actor, { id })).name}"`);
}

export async function restoreDepartmentAction(id: string): Promise<DepartmentActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => `Restored "${(await teams.restoreTeam(actor, { id })).name}"`);
}

export async function addMemberAction(teamId: string, userId: string): Promise<DepartmentActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    await teams.addMember(actor, { teamId, userId });
    return "Added";
  });
}

export async function removeMemberAction(teamId: string, userId: string): Promise<DepartmentActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    await teams.removeMember(actor, { teamId, userId });
    return "Removed";
  });
}

export async function setMemberRoleAction(teamId: string, userId: string, lead: boolean): Promise<DepartmentActionResult> {
  const { actor } = await requireAdmin();
  return attempt(async () => {
    await teams.setMemberRole(actor, { teamId, userId, role: lead ? "lead" : "member" });
    return lead ? "Made lead" : "No longer lead";
  });
}
