"use client";

import { useActionState } from "react";
import { Field, FormMessage, Input } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { setPasswordAction, type PasswordFormState } from "./actions";

const INITIAL: PasswordFormState = { saved: false, error: null, issues: {} };

export function PasswordForm({ hasPassword, email }: { hasPassword: boolean; email: string }) {
  const [state, formAction, pending] = useActionState(setPasswordAction, INITIAL);
  const issue = (name: string) => state.issues[name];
  const done = state.saved && !pending;

  return (
    <form key={done ? "saved" : "editing"} action={formAction} className="grid gap-4 rounded-xl border bg-card p-4 sm:p-5" noValidate>
      {state.error && <FormMessage tone="error">{state.error}</FormMessage>}
      {done && <FormMessage tone="success">Password saved. You can now sign in with it.</FormMessage>}

      {/* Lets password managers file the new password under the right account. */}
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />

      {hasPassword && (
        <Field label="Current password" htmlFor="currentPassword" error={issue("currentPassword")}>
          <Input id="currentPassword" name="currentPassword" type="password" autoComplete="current-password" required aria-invalid={!!issue("currentPassword")} />
        </Field>
      )}
      <Field label="New password" htmlFor="newPassword" error={issue("newPassword")} hint="At least 10 characters.">
        <Input id="newPassword" name="newPassword" type="password" autoComplete="new-password" minLength={10} required aria-invalid={!!issue("newPassword")} />
      </Field>
      <Field label="Repeat new password" htmlFor="confirmPassword" error={issue("confirmPassword")}>
        <Input id="confirmPassword" name="confirmPassword" type="password" autoComplete="new-password" required aria-invalid={!!issue("confirmPassword")} />
      </Field>

      <div className="flex justify-end">
        <Button type="submit" className="press h-11 w-full sm:h-9 sm:w-auto" disabled={pending}>
          {pending ? "Saving…" : hasPassword ? "Change password" : "Set password"}
        </Button>
      </div>
    </form>
  );
}
