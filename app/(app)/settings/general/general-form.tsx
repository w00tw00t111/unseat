"use client";

import { useActionState, useEffect, useState } from "react";
import { Field, FormMessage, Input, Select } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import type { GeneralSettings } from "@/lib/services/settings";
import { saveGeneralAction, type GeneralFormState } from "./actions";

const INITIAL: GeneralFormState = { saved: false, error: null, issues: {}, values: null };

export function GeneralForm({ initial }: { initial: GeneralSettings }) {
  const [state, formAction, pending] = useActionState(saveGeneralAction, INITIAL);
  const [zones, setZones] = useState<string[]>([initial.timezone]);

  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setZones(Intl.supportedValuesOf("timeZone"));
    } catch {
      // Older browsers: keep the saved zone only.
    }
  }, []);

  const issue = (name: string) => state.issues[name];
  // After an error, show what was typed; otherwise the saved values.
  const value = (name: keyof GeneralSettings) => state.values?.[name] ?? initial[name] ?? "";

  return (
    <form action={formAction} className="grid gap-5 rounded-xl border bg-card p-4 sm:p-5" noValidate>
      {state.error && <FormMessage tone="error">{state.error}</FormMessage>}
      {state.saved && !pending && <FormMessage tone="success">Saved.</FormMessage>}

      <Field label="Organisation name" htmlFor="orgName" error={issue("orgName")}>
        <Input id="orgName" name="orgName" defaultValue={value("orgName")} required aria-invalid={!!issue("orgName")} />
      </Field>
      <Field
        label="Helpdesk name"
        htmlFor="helpdeskName"
        error={issue("helpdeskName")}
        hint="Shown on emails, e.g. “Acme IT Help”. Leave empty to use the organisation name."
      >
        <Input id="helpdeskName" name="helpdeskName" defaultValue={value("helpdeskName")} />
      </Field>
      <Field
        label="Support email address"
        htmlFor="supportAddress"
        error={issue("supportAddress")}
        hint="Customers write here and replies come from here. Use a domain verified in Resend."
      >
        <Input
          id="supportAddress"
          name="supportAddress"
          type="email"
          inputMode="email"
          defaultValue={value("supportAddress")}
          aria-invalid={!!issue("supportAddress")}
        />
      </Field>
      <Field label="Time zone" htmlFor="timezone" error={issue("timezone")} hint="Used for business hours and SLAs.">
        <Select id="timezone" name="timezone" defaultValue={value("timezone")} key={zones.length}>
          {zones.map((z) => (
            <option key={z} value={z}>
              {z.replaceAll("_", " ")}
            </option>
          ))}
        </Select>
      </Field>

      <div className="flex justify-end">
        <Button type="submit" className="press h-11 w-full sm:h-9 sm:w-auto" disabled={pending}>
          {pending ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </form>
  );
}
