"use server";

import { requireStaff } from "@/lib/auth/session";
import { ValidationFailed } from "@/lib/errors";
import * as users from "@/lib/services/users";

export type PasswordFormState = { saved: boolean; error: string | null; issues: Record<string, string> };

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

export async function setPasswordAction(_prev: PasswordFormState, form: FormData): Promise<PasswordFormState> {
  const { actor } = await requireStaff();
  const newPassword = text(form, "newPassword");
  if (newPassword !== text(form, "confirmPassword")) {
    return { saved: false, error: null, issues: { confirmPassword: "The two passwords don't match." } };
  }
  try {
    await users.setPassword(actor, { currentPassword: text(form, "currentPassword") || undefined, newPassword });
  } catch (err) {
    if (err instanceof ValidationFailed) return { saved: false, error: null, issues: err.issues };
    console.error("account: set password failed", err);
    return { saved: false, error: "Couldn't save your password. Try again in a moment.", issues: {} };
  }
  return { saved: true, error: null, issues: {} };
}
