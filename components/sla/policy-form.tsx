"use client";

// One SLA policy: which tickets it covers (conditions, the same builder as
// workflows), the targets per priority, the calendar the clock runs on, and
// what happens when a target is at risk or missed.
//
// The server validates with the same schemas it runs; issues come back keyed
// by path ("targets.urgent.firstResponseMinutes", "conditions.all.0") and
// show next to the input they're about.

import { Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deletePolicyAction, savePolicyAction } from "@/app/(app)/settings/sla/actions";
import { Field, FormMessage, Input, Select } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { PRIORITY_LABEL } from "@/components/tickets/chips";
import { ConditionBuilder } from "@/components/workflows/condition-builder";
import type { CalendarDto, SlaPolicyDto } from "@/lib/services/sla";
import type { WorkflowCatalog } from "@/lib/services/workflows";
import { DEFAULT_ESCALATIONS, DEFAULT_TARGETS, type Escalations, type Targets } from "@/lib/sla/policy";
import type { Conditions } from "@/lib/workflows/conditions";
import { hoursSummary } from "./hours-summary";
import { TargetInput } from "./target-input";

type Draft = {
  name: string;
  enabled: boolean;
  conditions: Conditions;
  targets: Targets;
  calendarId: string | null;
  escalations: Escalations;
};

// Most urgent first: the row people look at first.
const PRIORITIES = ["urgent", "high", "normal", "low"] as const;

function issuesUnder(issues: Record<string, string>, prefix: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(issues)
      .filter(([key]) => key.startsWith(`${prefix}.`))
      .map(([key, message]) => [key.slice(prefix.length + 1), message]),
  );
}

export function PolicyForm({
  policy,
  calendars,
  catalog,
}: {
  policy: SlaPolicyDto | null;
  calendars: CalendarDto[];
  catalog: WorkflowCatalog;
}) {
  const router = useRouter();
  const isDefault = policy?.isDefault ?? false;
  const [draft, setDraft] = useState<Draft>(
    policy
      ? {
          name: policy.name,
          enabled: policy.enabled,
          conditions: policy.conditions,
          targets: policy.targets,
          calendarId: policy.calendarId ?? calendars[0]?.id ?? null,
          escalations: policy.escalations,
        }
      : {
          name: "",
          enabled: true,
          conditions: { all: [] },
          targets: DEFAULT_TARGETS,
          calendarId: calendars[0]?.id ?? null,
          escalations: DEFAULT_ESCALATIONS,
        },
  );
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, start] = useTransition();

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const setTarget = (priority: (typeof PRIORITIES)[number], key: "firstResponseMinutes" | "resolutionMinutes", minutes: number | null) =>
    setDraft((d) => ({ ...d, targets: { ...d.targets, [priority]: { ...d.targets[priority], [key]: minutes } } }));
  const setEscalation = <K extends keyof Escalations>(key: K, value: Escalations[K]) =>
    setDraft((d) => ({ ...d, escalations: { ...d.escalations, [key]: value } }));

  const calendar = calendars.find((c) => c.id === draft.calendarId) ?? calendars[0];
  const dayMinutes = calendar?.dayMinutes ?? 540;

  const save = () =>
    start(async () => {
      const result = await savePolicyAction({ ...draft, id: policy?.id });
      setIssues(result.ok ? {} : result.issues);
      setMessage({ ok: result.ok, text: result.message });
      if (result.ok && !policy && result.data) router.replace(`/settings/sla/${result.data.id}`);
    });

  const remove = () =>
    start(async () => {
      if (!policy) return;
      const result = await deletePolicyAction(policy.id);
      if (result.ok) router.replace("/settings/sla");
      else setMessage({ ok: false, text: result.message });
    });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      noValidate
      className="grid gap-5"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/settings/sla" className="text-[0.82rem] text-muted-foreground underline-offset-4 hover:underline">
            SLAs
          </Link>
          <h2 className="mt-0.5 text-lg">{policy ? policy.name : "New policy"}</h2>
        </div>
        {!isDefault && (
          <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm">
            <Switch checked={draft.enabled} onCheckedChange={(on) => set("enabled", on)} aria-label="Policy is on" />
            {draft.enabled ? "On" : "Off"}
          </label>
        )}
      </div>

      {message && <FormMessage tone={message.ok ? "success" : "error"}>{message.text}</FormMessage>}

      <Field label="Name" htmlFor="policy-name" error={issues.name}>
        <Input
          id="policy-name"
          value={draft.name}
          maxLength={80}
          placeholder="Enterprise customers"
          aria-invalid={!!issues.name || undefined}
          onChange={(e) => set("name", e.target.value)}
        />
      </Field>

      <Section step="Covers" title={isDefault ? "Every ticket no other policy matches" : "Tickets that match"}>
        {isDefault ? (
          <p className="text-[0.85rem] text-muted-foreground">
            The default policy is checked last and catches everything else, so every ticket always has targets. It can&apos;t be switched off or deleted.
          </p>
        ) : (
          <>
            <ConditionBuilder
              value={draft.conditions}
              onChange={(c) => set("conditions", c)}
              // A policy is picked before the ticket has any SLA status, so "SLA" isn't offered here.
              fields={catalog.fields.filter((f) => f.field !== "sla_status")}
              agents={catalog.agents}
              issues={issuesUnder(issues, "conditions")}
              idPrefix="sla-cond"
            />
            {issues.conditions && <p className="mt-2 text-[0.78rem] text-destructive">{issues.conditions}</p>}
          </>
        )}
      </Section>

      <Section step="Targets" title="Respond and resolve within, in business time">
        <div role="table" aria-label="Targets per priority" className="grid gap-y-2">
          <div role="row" className="hidden grid-cols-[5.5rem_1fr_1fr] gap-3 text-[0.75rem] text-muted-foreground sm:grid">
            <span role="columnheader">Priority</span>
            <span role="columnheader">First response</span>
            <span role="columnheader">Resolution</span>
          </div>
          {PRIORITIES.map((p) => (
            <div
              role="row"
              key={p}
              className="grid grid-cols-2 items-start gap-x-3 gap-y-1.5 border-t pt-2 first-of-type:border-t-0 sm:grid-cols-[5.5rem_1fr_1fr] sm:border-t-0 sm:pt-0"
            >
              <span role="rowheader" className="col-span-2 text-sm font-medium sm:col-span-1 sm:pt-2">
                {PRIORITY_LABEL[p]}
              </span>
              <span role="cell">
                <span className="mb-1 block text-[0.72rem] text-muted-foreground sm:hidden">First response</span>
                <TargetInput
                  key={`${p}-first-${dayMinutes}`}
                  id={`target-${p}-first`}
                  label={`${PRIORITY_LABEL[p]} first response`}
                  value={draft.targets[p].firstResponseMinutes}
                  onChange={(m) => setTarget(p, "firstResponseMinutes", m)}
                  dayMinutes={dayMinutes}
                  error={issues[`targets.${p}.firstResponseMinutes`]}
                />
              </span>
              <span role="cell">
                <span className="mb-1 block text-[0.72rem] text-muted-foreground sm:hidden">Resolution</span>
                <TargetInput
                  key={`${p}-resolution-${dayMinutes}`}
                  id={`target-${p}-resolution`}
                  label={`${PRIORITY_LABEL[p]} resolution`}
                  value={draft.targets[p].resolutionMinutes}
                  onChange={(m) => setTarget(p, "resolutionMinutes", m)}
                  dayMinutes={dayMinutes}
                  error={issues[`targets.${p}.resolutionMinutes`]}
                />
              </span>
            </div>
          ))}
        </div>
        <p className="mt-3 text-[0.78rem] text-muted-foreground">
          A work day is one day of the calendar below ({Math.round((dayMinutes / 60) * 10) / 10} hours). Warnings go out at 75% of a target.
        </p>
      </Section>

      <Section step="Clock" title="Count time on this calendar">
        <Field
          label="Business hours"
          htmlFor="policy-calendar"
          error={issues.calendarId}
          hint={
            calendar ? (
              <>
                {hoursSummary(calendar.weeklyHours)} · {calendar.timezone} ·{" "}
                <Link href={`/settings/sla/calendars/${calendar.id}`} className="text-link underline-offset-4 hover:underline">
                  Edit calendar
                </Link>
              </>
            ) : null
          }
        >
          <Select id="policy-calendar" value={draft.calendarId ?? ""} onChange={(e) => set("calendarId", e.target.value || null)} className="max-w-sm">
            {calendars.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
      </Section>

      <Section step="Escalate" title="When a target is at risk or missed">
        <div className="grid gap-1">
          <Toggle
            checked={draft.escalations.notifyOnWarning}
            onChange={(on) => setEscalation("notifyOnWarning", on)}
            title="Email at 75%"
            text="Tells the assignee, or every admin if nobody is assigned."
          />
          <Toggle
            checked={draft.escalations.notifyOnBreach}
            onChange={(on) => setEscalation("notifyOnBreach", on)}
            title="Email when missed"
            text="Tells the assignee and every admin."
          />
          <Toggle
            checked={draft.escalations.raisePriorityOnBreach}
            onChange={(on) => setEscalation("raisePriorityOnBreach", on)}
            title="Raise priority when missed"
            text="One step up (Normal to High), once per target. Never past Urgent."
          />
        </div>
        <Field
          label="Reassign when missed"
          htmlFor="policy-reassign"
          error={issues["escalations.reassignToOnBreach"]}
          hint="Hands the ticket to this person once, when a target is missed."
          className="mt-3 max-w-sm"
        >
          <Select
            id="policy-reassign"
            value={draft.escalations.reassignToOnBreach ?? ""}
            onChange={(e) => setEscalation("reassignToOnBreach", e.target.value || null)}
          >
            <option value="">Don&apos;t reassign</option>
            {catalog.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
        <p className="mt-3 text-[0.78rem] text-muted-foreground">
          Need more? Workflows can react to &ldquo;SLA warning&rdquo; and &ldquo;SLA breached&rdquo;.
        </p>
      </Section>

      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        <Button type="submit" className="press h-11 sm:h-9" disabled={saving}>
          {saving ? "Saving…" : policy ? "Save policy" : "Create policy"}
        </Button>
        {policy &&
          !isDefault &&
          (confirmDelete ? (
            <span className="ml-auto flex flex-wrap items-center gap-2 text-[0.82rem]">
              Delete this policy? Its tickets move to the next one that matches.
              <Button type="button" variant="destructive" className="press h-11 sm:h-8" onClick={remove} disabled={saving}>
                Delete policy
              </Button>
              <Button type="button" variant="ghost" className="press h-11 sm:h-8" onClick={() => setConfirmDelete(false)}>
                Keep it
              </Button>
            </span>
          ) : (
            <Button type="button" variant="ghost" className="press ml-auto h-11 text-destructive sm:h-9" onClick={() => setConfirmDelete(true)}>
              <Trash2 aria-hidden className="size-4" />
              Delete policy
            </Button>
          ))}
      </div>
    </form>
  );
}

function Toggle({ checked, onChange, title, text }: { checked: boolean; onChange: (on: boolean) => void; title: string; text: string }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1 text-sm">
      <Switch checked={checked} onCheckedChange={onChange} className="mt-0.5" aria-label={title} />
      <span>
        <span className="font-medium">{title}</span>
        <span className="block text-[0.82rem] text-muted-foreground">{text}</span>
      </span>
    </label>
  );
}

function Section({ step, title, children }: { step: string; title: string; children: React.ReactNode }) {
  const id = `section-${step.toLowerCase()}`;
  return (
    <section aria-labelledby={id} className="rounded-xl border bg-card p-3 sm:p-4">
      <h3 id={id} className="mb-3 flex items-baseline gap-2 text-sm">
        <span className="font-mono text-[0.7rem] font-medium tracking-wider text-link uppercase">{step}</span>
        <span>{title}</span>
      </h3>
      {children}
    </section>
  );
}
