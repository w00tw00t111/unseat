"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth/session";
import { Conflict, ValidationFailed } from "@/lib/errors";
import * as users from "@/lib/services/users";

export type InviteFormState = {
  error: string | null;
  issues: Record<string, string>;
  /** Set after a successful invite, to show what happened. */
  invited: { email: string; inviteEmail: users.InviteResult["inviteEmail"]; withPassword: boolean } | null;
  /** What was typed (not the password), shown again after an error. */
  values: Record<string, string>;
};

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

export async function inviteAction(_prev: InviteFormState, form: FormData): Promise<InviteFormState> {
  const { actor } = await requireAdmin();
  const temporaryPassword = text(form, "temporaryPassword");
  const values = { email: text(form, "email"), name: text(form, "name"), role: text(form, "role") };
  try {
    const result = await users.invite(actor, {
      email: text(form, "email"),
      name: text(form, "name"),
      role: text(form, "role") === "admin" ? "admin" : "agent",
      temporaryPassword: temporaryPassword || undefined,
      // The ticked departments; none ticked means the default one.
      teamIds: form.getAll("teamIds").filter((v): v is string => typeof v === "string" && v !== ""),
    });
    revalidatePath("/settings/users");
    return {
      error: null,
      issues: {},
      invited: { email: result.user.email, inviteEmail: result.inviteEmail, withPassword: Boolean(temporaryPassword) },
      values: {},
    };
  } catch (err) {
    if (err instanceof ValidationFailed) return { error: null, issues: err.issues, invited: null, values };
    if (err instanceof Conflict) return { error: err.message, issues: {}, invited: null, values };
    console.error("settings: invite failed", err);
    return { error: "Couldn't invite them. Try again in a moment.", issues: {}, invited: null, values };
  }
}

export async function changeRoleAction(userId: string, role: "admin" | "agent" | "requester"): Promise<{ error: string | null }> {
  const { actor } = await requireAdmin();
  try {
    await users.changeRole(actor, { userId, role });
  } catch (err) {
    if (err instanceof Conflict) return { error: err.message };
    console.error("settings: change role failed", err);
    return { error: "Couldn't change the role. Try again in a moment." };
  }
  revalidatePath("/settings/users");
  return { error: null };
}
