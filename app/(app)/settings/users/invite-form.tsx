"use client";

import { useActionState } from "react";
import { Field, FormMessage, Input, Select } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { inviteAction, type InviteFormState } from "./actions";

const INITIAL: InviteFormState = { error: null, issues: {}, invited: null, values: {} };

function inviteMessage(invited: NonNullable<InviteFormState["invited"]>): string {
  const how = invited.withPassword ? " They can also sign in with the temporary password you set." : "";
  if (invited.inviteEmail === "sent") return `Invitation sent to ${invited.email}.${how}`;
  if (invited.inviteEmail === "not_configured") {
    return invited.withPassword
      ? `${invited.email} can sign in with the temporary password you set. Email isn't set up, so no invitation was sent.`
      : `${invited.email} was added, but email isn't set up, so no invitation was sent. Set a temporary password to let them sign in.`;
  }
  return `${invited.email} was added, but the invitation email failed. They can ask for a sign-in link on the sign-in page.${how}`;
}

export function InviteForm({ emailAvailable }: { emailAvailable: boolean }) {
  const [state, formAction, pending] = useActionState(inviteAction, INITIAL);
  const issue = (name: string) => state.issues[name];
  const typed = (name: string) => state.values[name] ?? "";

  return (
    // key resets the fields after each successful invite.
    <form key={state.invited?.email ?? "new"} action={formAction} className="grid gap-4 rounded-xl border bg-card p-4 sm:p-5" noValidate>
      {state.error && <FormMessage tone="error">{state.error}</FormMessage>}
      {state.invited && (
        <FormMessage tone={state.invited.inviteEmail === "failed" ? "error" : "success"}>{inviteMessage(state.invited)}</FormMessage>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" htmlFor="invite-name" error={issue("name")}>
          <Input id="invite-name" name="name" autoComplete="off" defaultValue={typed("name")} required aria-invalid={!!issue("name")} />
        </Field>
        <Field label="Email" htmlFor="invite-email" error={issue("email")}>
          <Input id="invite-email" name="email" type="email" inputMode="email" autoComplete="off" defaultValue={typed("email")} required aria-invalid={!!issue("email")} />
        </Field>
        <Field label="Role" htmlFor="invite-role" hint="Agents work tickets and write articles. Admins also change settings.">
          <Select id="invite-role" name="role" defaultValue={typed("role") || "agent"}>
            <option value="agent">Agent</option>
            <option value="admin">Admin</option>
          </Select>
        </Field>
        <Field
          label="Temporary password (optional)"
          htmlFor="invite-password"
          error={issue("temporaryPassword")}
          hint={emailAvailable ? "Only needed if they can't receive email." : "Email isn't set up, so set one to let them sign in."}
        >
          <Input id="invite-password" name="temporaryPassword" type="password" autoComplete="new-password" aria-invalid={!!issue("temporaryPassword")} />
        </Field>
      </div>

      <div className="flex justify-end">
        <Button type="submit" className="press h-11 w-full sm:h-9 sm:w-auto" disabled={pending}>
          {pending ? "Inviting…" : "Invite teammate"}
        </Button>
      </div>
    </form>
  );
}
