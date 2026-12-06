"use client";

// The form on /runbooks/new. Left: what the runbook is for (kind, template,
// the person, the key date, the people involved). Right: the dated task list
// the server works out (Preview tasks), and Start. Any change to the form
// clears the preview, so what's started is always what was last shown.

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { previewRunbookAction, startRunbookAction, type RunbookFormInput } from "@/app/(app)/runbooks/actions";
import { Field, Input, Label, Select } from "@/components/shell/form-controls";
import type { RunbookPreviewDto, TemplateOptionDto } from "@/lib/services/runbooks";
import { cn } from "@/lib/utils";
import { dueLabel } from "./runbook-panel";

type Kind = "onboarding" | "offboarding";
type Role = "hr" | "manager" | "facilities" | "finance";
type Person = { name: string; email: string };

export type RunbookPrefill = {
  requestedNumber: number;
  kind: Kind;
  templateId: string | null;
  subject: Partial<Record<SubjectKey, string>> & { name: string };
  anchorDate: string;
  cutoffTime: string | null;
  stakeholders: { role: Role; name: string; email: string }[];
};

const SUBJECT_KEYS = ["name", "title", "department", "location", "employmentType", "managerName", "managerEmail", "personalEmail", "equipment", "notes"] as const;
type SubjectKey = (typeof SUBJECT_KEYS)[number];

// The manager comes from the person's details; these three are named here.
const OTHER_ROLES: { role: Exclude<Role, "manager">; label: string }[] = [
  { role: "hr", label: "HR" },
  { role: "facilities", label: "Facilities" },
  { role: "finance", label: "Finance" },
];

const BUTTON =
  "press inline-flex h-11 items-center justify-center rounded-lg px-3.5 text-[0.85rem] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 sm:h-9";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="grid gap-3 border-t pt-4 first:border-t-0 first:pt-0">
      <legend className="mb-1 text-[0.72rem] font-medium tracking-wide text-muted-foreground uppercase">{title}</legend>
      {children}
    </fieldset>
  );
}

export function NewRunbookForm({ templates, prefill, timeZone }: { templates: TemplateOptionDto[]; prefill: RunbookPrefill | null; timeZone: string }) {
  const router = useRouter();
  const [kind, setKind] = useState<Kind>(prefill?.kind ?? "onboarding");
  const firstOf = (k: Kind) => templates.find((t) => t.kind === k);
  const [templateId, setTemplateId] = useState(prefill?.templateId ?? firstOf(prefill?.kind ?? "onboarding")?.id ?? "");
  const [confidential, setConfidential] = useState(() => templates.find((t) => t.id === templateId)?.confidentialDefault ?? false);
  const [subject, setSubject] = useState<Record<SubjectKey, string>>(() =>
    Object.fromEntries(SUBJECT_KEYS.map((k) => [k, prefill?.subject[k] ?? ""])) as Record<SubjectKey, string>,
  );
  const [anchorDate, setAnchorDate] = useState(prefill?.anchorDate ?? "");
  const [cutoffTime, setCutoffTime] = useState(prefill?.cutoffTime ?? "17:00");
  const [people, setPeople] = useState<Record<Exclude<Role, "manager">, Person>>(() => {
    const named = (role: Role) => prefill?.stakeholders.find((s) => s.role === role);
    return {
      hr: { name: named("hr")?.name ?? "", email: named("hr")?.email ?? "" },
      facilities: { name: named("facilities")?.name ?? "", email: named("facilities")?.email ?? "" },
      finance: { name: named("finance")?.name ?? "", email: named("finance")?.email ?? "" },
    };
  });
  const [preview, setPreview] = useState<RunbookPreviewDto | null>(null);
  // Once there's been a plan, the button offers to redo it (it's stale or current).
  const [previewedOnce, setPreviewedOnce] = useState(false);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [status, setStatus] = useState("");
  const [pending, start] = useTransition();

  const choices = templates.filter((t) => t.kind === kind);
  const template = templates.find((t) => t.id === templateId);

  // Any edit makes the shown plan stale.
  const changed = () => {
    if (preview) setStatus("Details changed. Preview again before starting.");
    setPreview(null);
  };
  const pickKind = (next: Kind) => {
    if (next === kind) return;
    setKind(next);
    const first = firstOf(next);
    setTemplateId(first?.id ?? "");
    setConfidential(first?.confidentialDefault ?? false);
    changed();
  };
  const setField = (key: SubjectKey, value: string) => {
    setSubject((s) => ({ ...s, [key]: value }));
    changed();
  };

  const input = (): RunbookFormInput => {
    const stakeholders: RunbookFormInput["stakeholders"] = [];
    for (const { role } of OTHER_ROLES) {
      const p = people[role];
      if (p.email.trim()) stakeholders.push({ role, name: p.name, email: p.email });
    }
    if (subject.managerEmail.trim()) stakeholders.push({ role: "manager", name: subject.managerName, email: subject.managerEmail });
    const cleaned = Object.fromEntries(SUBJECT_KEYS.map((k) => [k, subject[k].trim() || undefined])) as RunbookFormInput["subject"];
    if (kind === "offboarding") delete cleaned.personalEmail;
    return {
      kind,
      templateId,
      anchorDate,
      ...(kind === "offboarding" ? { cutoffTime } : {}),
      subject: { ...cleaned, name: subject.name },
      stakeholders,
      confidential,
      ...(prefill ? { requestedNumber: prefill.requestedNumber } : {}),
    };
  };

  const runPreview = () => {
    setStatus("");
    start(async () => {
      const result = await previewRunbookAction(input());
      if (!result.ok) {
        setIssues(result.issues);
        setStatus(result.message);
        return;
      }
      setIssues({});
      setPreview(result.preview);
      setPreviewedOnce(true);
      setStatus(`${result.preview.tasks.length} tasks planned.`);
    });
  };

  const runStart = () => {
    setStatus("Starting…");
    start(async () => {
      const result = await startRunbookAction(input());
      if (!result.ok) {
        setIssues(result.issues);
        setStatus(result.message);
        return;
      }
      setStatus("Runbook started.");
      router.push(`/tickets/${result.number}`);
    });
  };

  const err = (key: string) => issues[key];
  const subjectInput = (key: SubjectKey, label: string, props: React.ComponentProps<typeof Input> = {}, hint?: string) => (
    <Field label={label} htmlFor={`runbook-${key}`} error={err(`subject.${key}`)} hint={hint}>
      <Input
        id={`runbook-${key}`}
        value={subject[key]}
        onChange={(e) => setField(key, e.target.value)}
        aria-invalid={Boolean(err(`subject.${key}`)) || undefined}
        {...props}
      />
    </Field>
  );
  const segment = (active: boolean) =>
    cn(
      "press inline-flex h-11 flex-1 items-center justify-center rounded-md px-3 text-[0.85rem] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8",
      active ? "bg-card text-foreground shadow-xs" : "text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
    );
  const anchorLabel = kind === "onboarding" ? "Start date" : "Last day";

  return (
    <form
      className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]"
      onSubmit={(e) => {
        e.preventDefault();
        runPreview();
      }}
    >
      <div className="grid gap-5 rounded-xl border bg-card p-4 sm:p-5">
        <Section title="Runbook">
          {!prefill && (
            <div role="group" aria-label="Kind" className="flex rounded-lg bg-secondary p-0.5 sm:w-fit">
              <button type="button" aria-pressed={kind === "onboarding"} className={segment(kind === "onboarding")} onClick={() => pickKind("onboarding")}>
                Onboarding
              </button>
              <button type="button" aria-pressed={kind === "offboarding"} className={segment(kind === "offboarding")} onClick={() => pickKind("offboarding")}>
                Offboarding
              </button>
            </div>
          )}
          <Field label="Template" htmlFor="runbook-template" error={err("templateId")} hint={template?.description ?? undefined}>
            <Select
              id="runbook-template"
              value={templateId}
              onChange={(e) => {
                setTemplateId(e.target.value);
                setConfidential(templates.find((t) => t.id === e.target.value)?.confidentialDefault ?? false);
                changed();
              }}
            >
              {choices.length === 0 && <option value="">No {kind} templates yet</option>}
              {choices.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.taskCount} tasks)
                </option>
              ))}
            </Select>
          </Field>
          <label className="flex min-h-11 cursor-pointer items-start gap-2.5 text-[0.85rem] sm:min-h-0">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-primary"
              checked={confidential}
              onChange={(e) => {
                setConfidential(e.target.checked);
                changed();
              }}
            />
            <span>
              Confidential
              <span className="block text-[0.8rem] text-muted-foreground">Only admins, you and the people assigned to its tasks can see it. No task links are emailed before the cut-off.</span>
            </span>
          </label>
        </Section>

        <Section title="Person">
          <div className="grid gap-3 sm:grid-cols-2">
            {subjectInput("name", "Name", { required: true, autoComplete: "off" })}
            {subjectInput("title", "Job title")}
            {subjectInput("department", "Their department", {}, "As HR knows it, e.g. Field service")}
            {subjectInput("location", "Location", { placeholder: "Remote, or an office" })}
            {subjectInput("employmentType", "Employment type", { list: "runbook-employment-types" })}
            {kind === "onboarding" && subjectInput("personalEmail", "Personal email", { type: "email" }, "Where first-day sign-in details go")}
            {subjectInput("managerName", "Manager's name")}
            {subjectInput("managerEmail", "Manager's email", { type: "email" }, "Gets the manager's tasks by email link")}
          </div>
          <datalist id="runbook-employment-types">
            <option value="Employee" />
            <option value="Contractor" />
            <option value="Intern" />
          </datalist>
          {subjectInput("equipment", "Equipment", { placeholder: kind === "onboarding" ? "Laptop, phone, monitors" : "Devices to collect" })}
          <Field label="Notes" htmlFor="runbook-notes" error={err("subject.notes")}>
            <textarea
              id="runbook-notes"
              rows={3}
              value={subject.notes}
              onChange={(e) => setField("notes", e.target.value)}
              className="w-full rounded-lg border border-input bg-card px-3 py-2 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/25 sm:text-sm"
            />
          </Field>
        </Section>

        <Section title="Dates">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={anchorLabel} htmlFor="runbook-anchor" error={err("anchorDate")} hint="Task due dates count business days from here">
              <Input
                id="runbook-anchor"
                type="date"
                required
                value={anchorDate}
                onChange={(e) => {
                  setAnchorDate(e.target.value);
                  changed();
                }}
              />
            </Field>
            {kind === "offboarding" && (
              <Field label="Access ends at" htmlFor="runbook-cutoff" error={err("cutoffAt") ?? err("cutoffTime")} hint={`On the last day, ${timeZone} time`}>
                <Input
                  id="runbook-cutoff"
                  type="time"
                  required
                  value={cutoffTime}
                  onChange={(e) => {
                    setCutoffTime(e.target.value);
                    changed();
                  }}
                />
              </Field>
            )}
          </div>
        </Section>

        <Section title="People without a login">
          <p className="-mt-1 text-[0.8rem] text-muted-foreground">Their tasks reach them as one-task email links. Leave a role empty if nobody does it.</p>
          {OTHER_ROLES.map(({ role, label }, i) => (
            <div key={role} className="grid gap-3 sm:grid-cols-2">
              <Field label={`${label} name`} htmlFor={`runbook-${role}-name`}>
                <Input
                  id={`runbook-${role}-name`}
                  value={people[role].name}
                  onChange={(e) => {
                    setPeople((p) => ({ ...p, [role]: { ...p[role], name: e.target.value } }));
                    changed();
                  }}
                />
              </Field>
              <Field label={`${label} email`} htmlFor={`runbook-${role}-email`} error={err(`stakeholders.${i}.email`)}>
                <Input
                  id={`runbook-${role}-email`}
                  type="email"
                  value={people[role].email}
                  onChange={(e) => {
                    setPeople((p) => ({ ...p, [role]: { ...p[role], email: e.target.value } }));
                    changed();
                  }}
                />
              </Field>
            </div>
          ))}
        </Section>
      </div>

      <aside aria-labelledby="runbook-plan-title" className="lg:sticky lg:top-6 lg:self-start">
        <div className="rounded-xl border bg-card">
          <div className="border-b px-4 py-3">
            <h2 id="runbook-plan-title" className="text-[0.95rem] font-medium">
              Task plan
            </h2>
            <p className="mt-0.5 text-[0.8rem] text-muted-foreground">
              {preview ? `${preview.template.name}, version ${preview.template.version}. Times in ${preview.timezone}.` : "Preview to see every task and when it's due."}
            </p>
          </div>

          {preview && (
            <>
              {preview.warnings.length > 0 && (
                <ul role="note" className="grid gap-1 border-b bg-warning-soft/60 px-4 py-2.5 text-[0.8rem] text-warning">
                  {preview.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
              <ol aria-label="Planned tasks" className="max-h-[28rem] overflow-y-auto py-1">
                {preview.tasks.map((t) => (
                  <li key={t.key} className="grid gap-0.5 px-4 py-2 text-[0.84rem]">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 break-words">{t.title}</span>
                      <span className="shrink-0 text-[0.78rem] text-muted-foreground tabular-nums">{dueLabel(t.dueAt, preview.timezone)}</span>
                    </span>
                    <span className="text-[0.78rem] text-muted-foreground">
                      {t.owner.label}
                      {t.isApproval && " · Approval"}
                      {t.day1Blocking && " · Needed for day 1"}
                      {t.blocked && ` · Waits for ${t.waitsFor.join(", ")}`}
                    </span>
                  </li>
                ))}
              </ol>
              {preview.skipped.length > 0 && (
                <p className="border-t px-4 py-2.5 text-[0.8rem] text-muted-foreground">Left out by their conditions: {preview.skipped.join(", ")}.</p>
              )}
            </>
          )}

          <div className="grid gap-2 border-t px-4 py-3 sm:flex sm:justify-end">
            <button type="submit" disabled={pending || !templateId} className={cn(BUTTON, "border bg-card [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary")}>
              {previewedOnce ? "Preview again" : "Preview tasks"}
            </button>
            <button
              type="button"
              disabled={pending || !preview}
              onClick={runStart}
              className={cn(BUTTON, "bg-primary text-primary-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85")}
            >
              Start runbook
            </button>
          </div>
        </div>
        <p role="status" aria-live="polite" className={cn("mt-2 px-1 text-[0.8rem]", Object.keys(issues).length ? "text-destructive" : "text-muted-foreground", !status && "sr-only")}>
          {status}
        </p>
        <Label className="sr-only">Times are in {timeZone}</Label>
      </aside>
    </form>
  );
}
