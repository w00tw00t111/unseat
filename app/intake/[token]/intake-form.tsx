"use client";

// The HR request form: who the person is, the key date, what they need, and
// who to answer. The server checks and cleans everything again; the checks
// here only save a round trip for an empty required field.

import { CircleCheck, UserMinus, UserPlus } from "lucide-react";
import { useActionState, useState } from "react";
import { Field, FormMessage, Input } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { RunbookKind } from "@/lib/services/runbook-intake";
import { cn } from "@/lib/utils";
import { submitIntakeAction, type IntakeState } from "./actions";

const KIND_INFO: Record<RunbookKind, { label: string; detail: string; icon: typeof UserPlus }> = {
  onboarding: { label: "Someone is joining", detail: "Accounts, a laptop and access ready for day one.", icon: UserPlus },
  offboarding: { label: "Someone is leaving", detail: "Access removed on time and equipment returned.", icon: UserMinus },
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="grid items-start gap-4 border-t pt-6 sm:grid-cols-2">
      <legend className="float-left mb-1 w-full text-[0.95rem] font-medium sm:col-span-2">{title}</legend>
      {children}
    </fieldset>
  );
}

export function IntakeForm({ token, helpdeskName, kinds }: { token: string; helpdeskName: string; kinds: RunbookKind[] }) {
  const [state, formAction, pending] = useActionState<IntakeState, FormData>(submitIntakeAction.bind(null, token), { result: null, values: {} });
  const [kind, setKind] = useState<RunbookKind>((state.values.kind as RunbookKind) || kinds[0]);
  const [formKey, setFormKey] = useState(0);
  const [sentHidden, setSentHidden] = useState<IntakeState["result"]>(null);

  const result = state.result;
  const issues = result?.status === "invalid" ? result.issues : {};
  const v = state.values;

  if (result?.status === "ok" && sentHidden !== result) {
    return (
      <div className="enter w-full max-w-md pt-[6vh]" role="status">
        <CircleCheck aria-hidden className="size-6 text-success" />
        <h1 className="mt-4 text-2xl">Request sent</h1>
        <p className="mt-2 text-[0.9rem] leading-relaxed text-muted-foreground">
          {helpdeskName} will review it and set up the steps.{" "}
          {result.receiptSent
            ? "We've emailed you a receipt; reply to it if anything changes."
            : "Keep a note of what you sent; we'll be in touch by email."}
        </p>
        <Button
          variant="outline"
          className="press mt-6 h-11 sm:h-9"
          onClick={() => {
            setSentHidden(result);
            setFormKey((k) => k + 1);
          }}
        >
          Send another request
        </Button>
      </div>
    );
  }

  const err = (field: string) => issues[field];
  const aria = (field: string) => (issues[field] ? { "aria-invalid": true, "aria-describedby": `${field}-error` } : {});

  return (
    <form key={formKey} action={formAction} className="enter grid w-full max-w-2xl gap-8" noValidate>
      <div>
        <h1 className="text-2xl">Tell IT about a joiner or leaver</h1>
        <p className="mt-2 max-w-prose text-[0.9rem] leading-relaxed text-muted-foreground">
          {helpdeskName} gets everything ready in time. Fields marked optional can wait; reply to your receipt to add them later.
        </p>
      </div>

      {(issues._ || result?.status === "rate_limited") && (
        <FormMessage tone="error">{issues._ ?? "Too many requests from here. Wait a while, then try again."}</FormMessage>
      )}

      <div role="radiogroup" aria-label="Kind of request" className={cn("grid gap-3", kinds.length > 1 && "sm:grid-cols-2")}>
        {kinds.map((k) => {
          const { label, detail, icon: Icon } = KIND_INFO[k];
          return (
            <label
              key={k}
              className={cn(
                "press flex cursor-pointer gap-3 rounded-xl border bg-card p-4 transition-[border-color,box-shadow] duration-150",
                "has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/25",
                kind === k ? "border-foreground/40 shadow-[0_0_0_1px] shadow-foreground/40" : "hover:border-foreground/20",
              )}
            >
              <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="sr-only" />
              <Icon aria-hidden className={cn("mt-0.5 size-5 shrink-0", kind === k ? "text-foreground" : "text-muted-foreground")} />
              <span>
                <span className="block text-[0.9rem] font-medium">{label}</span>
                <span className="mt-0.5 block text-[0.82rem] leading-snug text-muted-foreground">{detail}</span>
              </span>
            </label>
          );
        })}
      </div>
      {err("kind") && <p className="-mt-6 text-[0.8rem] text-destructive">{err("kind")}</p>}

      <Section title="The person">
        <Field label="Full name" htmlFor="name" error={err("name")}>
          <Input id="name" name="name" autoComplete="off" required defaultValue={v.name} {...aria("name")} />
        </Field>
        <Field label="Job title (optional)" htmlFor="title" error={err("title")}>
          <Input id="title" name="title" autoComplete="off" defaultValue={v.title} {...aria("title")} />
        </Field>
        <Field label="Their department (optional)" htmlFor="department" error={err("department")}>
          <Input id="department" name="department" autoComplete="off" defaultValue={v.department} {...aria("department")} />
        </Field>
        <Field label="Employment type (optional)" htmlFor="employmentType" hint="Employee, contractor, intern…" error={err("employmentType")}>
          <Input id="employmentType" name="employmentType" autoComplete="off" defaultValue={v.employmentType} {...aria("employmentType")} />
        </Field>
        <Field label="Manager's name (optional)" htmlFor="managerName" error={err("managerName")}>
          <Input id="managerName" name="managerName" autoComplete="off" defaultValue={v.managerName} {...aria("managerName")} />
        </Field>
        <Field label="Manager's email (optional)" htmlFor="managerEmail" error={err("managerEmail")}>
          <Input id="managerEmail" name="managerEmail" type="email" autoComplete="off" defaultValue={v.managerEmail} {...aria("managerEmail")} />
        </Field>
        <Field label="Location (optional)" htmlFor="location" hint="An office, or remote" error={err("location")}>
          <Input id="location" name="location" autoComplete="off" defaultValue={v.location} {...aria("location")} />
        </Field>
        {kind === "onboarding" && (
          <Field label="Personal email (optional)" htmlFor="personalEmail" hint="Where to send first-day details before they have a work account" error={err("personalEmail")}>
            <Input id="personalEmail" name="personalEmail" type="email" autoComplete="off" defaultValue={v.personalEmail} {...aria("personalEmail")} />
          </Field>
        )}
      </Section>

      <Section title={kind === "onboarding" ? "Start date" : "Last day"}>
        <Field label={kind === "onboarding" ? "First working day" : "Last working day"} htmlFor="date" error={err("date")}>
          <Input id="date" name="date" type="date" required defaultValue={v.date} {...aria("date")} />
        </Field>
        {kind === "offboarding" && (
          <Field label="Access ends at" htmlFor="cutoffTime" hint="Local time on the last day" error={err("cutoffTime")}>
            <Input id="cutoffTime" name="cutoffTime" type="time" required defaultValue={v.cutoffTime ?? "17:00"} {...aria("cutoffTime")} />
          </Field>
        )}
      </Section>

      <Section title="Anything else">
        <Field label={kind === "onboarding" ? "Equipment needed (optional)" : "Equipment to collect (optional)"} htmlFor="equipment" error={err("equipment")} className="sm:col-span-2">
          <Textarea id="equipment" name="equipment" rows={2} maxLength={1000} className="bg-card" defaultValue={v.equipment} {...aria("equipment")} />
        </Field>
        <Field label="Notes (optional)" htmlFor="notes" error={err("notes")} className="sm:col-span-2">
          <Textarea id="notes" name="notes" rows={3} maxLength={2000} className="bg-card" defaultValue={v.notes} {...aria("notes")} />
        </Field>
      </Section>

      <Section title="Your details">
        <Field label="Your name" htmlFor="hrName" error={err("hrName")}>
          <Input id="hrName" name="hrName" autoComplete="name" required defaultValue={v.hrName} {...aria("hrName")} />
        </Field>
        <Field label="Your work email" htmlFor="hrEmail" hint="We'll send your receipt here" error={err("hrEmail")}>
          <Input id="hrEmail" name="hrEmail" type="email" autoComplete="email" required defaultValue={v.hrEmail} {...aria("hrEmail")} />
        </Field>
      </Section>

      {/* Hidden from people (and screen readers); bots fill it in. */}
      <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor="website">Website</label>
        <input id="website" name="website" type="text" tabIndex={-1} autoComplete="off" />
      </div>

      <div className="flex flex-col-reverse items-stretch gap-3 border-t pt-6 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-[0.8rem] leading-snug text-muted-foreground">Nothing changes until someone at {helpdeskName} reviews it.</p>
        <Button type="submit" disabled={pending} className="press h-11 sm:h-9 sm:px-5">
          {pending ? "Sending…" : "Send request"}
        </Button>
      </div>
    </form>
  );
}
