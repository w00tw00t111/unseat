"use client";

// The first-run form: organisation, first admin, demo data. Submitting it
// creates the admin, signs them in and closes /setup for good.

import { useActionState, useEffect, useState } from "react";
import { Field, FormMessage, Input, Select } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { completeSetupAction, type SetupFormState } from "./actions";

const INITIAL: SetupFormState = { error: null, issues: {}, values: {} };

function browserTimezones(): string[] {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return ["UTC"];
  }
}

export function SetupForm({ needsToken, disabled }: { needsToken: boolean; disabled: boolean }) {
  const [state, formAction, pending] = useActionState(completeSetupAction, INITIAL);
  // Time zones come from the browser, so fill them in after mounting.
  const [zones, setZones] = useState<string[]>(["UTC"]);
  const [zone, setZone] = useState("UTC");

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setZones(browserTimezones());
    setZone(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  }, []);

  const issue = (name: string) => state.issues[name];
  const typed = (name: string) => state.values[name] ?? "";

  return (
    <form action={formAction} className="grid gap-6" noValidate>
      {state.error && <FormMessage tone="error">{state.error}</FormMessage>}

      <fieldset className="grid gap-4 rounded-xl border bg-card p-4 sm:p-5" disabled={disabled || pending}>
        <legend className="px-1 text-sm font-medium">Organisation</legend>
        <Field label="Organisation name" htmlFor="orgName" error={issue("orgName")}>
          <Input
            id="orgName"
            name="orgName"
            placeholder="Acme Robotics"
            defaultValue={typed("orgName")}
            required
            aria-invalid={!!issue("orgName")}
          />
        </Field>
        <Field
          label="Support email address"
          htmlFor="supportAddress"
          error={issue("supportAddress")}
          hint="The address customers write to. Replies are sent from it, so use a domain verified in Resend."
        >
          <Input
            id="supportAddress"
            name="supportAddress"
            type="email"
            inputMode="email"
            placeholder="help@acme-robotics.example"
            defaultValue={typed("supportAddress")}
            aria-invalid={!!issue("supportAddress")}
          />
        </Field>
        <Field label="Time zone" htmlFor="timezone" error={issue("timezone")} hint="Used for business hours and SLAs.">
          <Select id="timezone" name="timezone" value={zone} onChange={(e) => setZone(e.target.value)}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z.replaceAll("_", " ")}
              </option>
            ))}
          </Select>
        </Field>
      </fieldset>

      <fieldset className="grid gap-4 rounded-xl border bg-card p-4 sm:p-5" disabled={disabled || pending}>
        <legend className="px-1 text-sm font-medium">First admin</legend>
        <Field label="Your name" htmlFor="adminName" error={issue("adminName")}>
          <Input
            id="adminName"
            name="adminName"
            autoComplete="name"
            defaultValue={typed("adminName")}
            required
            aria-invalid={!!issue("adminName")}
          />
        </Field>
        <Field label="Your email" htmlFor="adminEmail" error={issue("adminEmail")}>
          <Input
            id="adminEmail"
            name="adminEmail"
            type="email"
            inputMode="email"
            autoComplete="username"
            defaultValue={typed("adminEmail")}
            required
            aria-invalid={!!issue("adminEmail")}
          />
        </Field>
        <Field label="Password" htmlFor="adminPassword" error={issue("adminPassword")} hint="At least 10 characters.">
          <Input
            id="adminPassword"
            name="adminPassword"
            type="password"
            autoComplete="new-password"
            minLength={10}
            required
            aria-invalid={!!issue("adminPassword")}
          />
        </Field>
      </fieldset>

      <fieldset className="grid gap-4 rounded-xl border bg-card p-4 sm:p-5" disabled={disabled || pending}>
        <legend className="px-1 text-sm font-medium">Demo data</legend>
        <label htmlFor="demoData" className="flex min-h-11 cursor-pointer items-start gap-3">
          {/* shadcn Checkbox (Base UI) submits "on" under this name, like a native checkbox. */}
          <Checkbox id="demoData" name="demoData" defaultChecked className="mt-0.5" />
          <span className="text-[0.88rem] leading-snug">
            <span className="font-medium">Add sample tickets and articles</span>
            <span className="block text-muted-foreground">
              Knowledge base articles, tickets and custom fields for Acme Robotics, a made-up company.
              Good for a test drive; delete them any time.
            </span>
          </span>
        </label>
      </fieldset>

      {needsToken && (
        <Field
          label="Setup token"
          htmlFor="setupToken"
          error={issue("setupToken")}
          hint="This install is locked with SETUP_TOKEN. Paste the same value here."
        >
          <Input id="setupToken" name="setupToken" type="password" autoComplete="off" required aria-invalid={!!issue("setupToken")} />
        </Field>
      )}

      <Button type="submit" className="press h-11 w-full sm:h-10" disabled={disabled || pending}>
        {pending ? "Creating your helpdesk…" : "Create helpdesk"}
      </Button>
    </form>
  );
}
