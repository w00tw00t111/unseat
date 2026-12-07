"use client";

// One runbook template: its name, whether runbooks from it start
// confidential, and its steps. Each step has an owner (a department, a
// person, or a stakeholder role like the manager), a due day counted in
// business days from the start date or last day, the steps it waits for,
// optional conditions ("only for remote staff"), and two flags: blocks Day 1,
// and needs an approval.
//
// Saving changed steps makes a new version; runbooks already running keep
// the version they started with. The server checks every rule again
// (lib/services/runbook-templates.ts) and its issues come back keyed by step
// ("tasks.2.dependsOn"), so each shows on the step it's about.

import { ArrowDown, ArrowUp, Archive, ChevronRight, Copy, History, Plus, RotateCcw, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import type { EditorOptions } from "@/app/(app)/settings/runbooks/editor-options";
import { archiveTemplateAction, restoreTemplateAction, saveTemplateAction } from "@/app/(app)/settings/runbooks/actions";
import { Field, FormMessage, Input, Label, Select } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ConditionBuilder } from "@/components/workflows/condition-builder";
import type { TemplateDto, TemplateTaskInput } from "@/lib/services/runbook-templates";
import type { Conditions } from "@/lib/workflows/conditions";
import { cn } from "@/lib/utils";

type Kind = "onboarding" | "offboarding";
type OwnerKind = "department" | "agent" | "stakeholder";
type Role = "hr" | "manager" | "facilities" | "finance";

type Step = {
  uid: string;
  key: string;
  /** New steps take their key from the title until someone edits the key. */
  keyFollowsTitle: boolean;
  title: string;
  bodyMd: string;
  ownerKind: OwnerKind;
  ownerTeamId: string | null;
  ownerUserId: string | null;
  ownerStakeholderRole: Role | null;
  offsetDays: number;
  dueTime: string | null;
  dependsOn: string[];
  conditions: Conditions;
  day1Blocking: boolean;
  isApproval: boolean;
};

const ROLE_LABEL: Record<Role, string> = { hr: "The HR contact", manager: "The manager", facilities: "Facilities", finance: "Finance" };
const ANCHOR: Record<Kind, string> = { onboarding: "the start date", offboarding: "the last day" };
const HOVER = "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground";
const ICON_BUTTON = cn(
  "press grid size-11 place-items-center rounded-lg text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40 sm:size-8",
  HOVER,
);

let uidCounter = 0;
const newUid = () => `s${++uidCounter}`;

/** A key from a title: "Order the laptop" → "order_the_laptop", unique among `taken`. */
function keyFrom(title: string, taken: Set<string>): string {
  let base = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 50);
  if (!/^[a-z]/.test(base)) base = `step${base ? `_${base}` : ""}`;
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  return key;
}

function toStep(t: TemplateDto["tasks"][number]): Step {
  return { ...t, uid: newUid(), keyFollowsTitle: false, ownerStakeholderRole: t.ownerStakeholderRole as Role | null };
}

function blankStep(steps: Step[], departments: EditorOptions["departments"]): Step {
  return {
    uid: newUid(),
    key: keyFrom("new step", new Set(steps.map((s) => s.key))),
    keyFollowsTitle: true,
    title: "",
    bodyMd: "",
    ownerKind: "department",
    ownerTeamId: departments[0]?.id ?? null,
    ownerUserId: null,
    ownerStakeholderRole: null,
    offsetDays: 0,
    dueTime: null,
    dependsOn: [],
    conditions: { all: [] },
    day1Blocking: false,
    isApproval: false,
  };
}

function toInput(s: Step): TemplateTaskInput {
  return {
    key: s.key,
    title: s.title,
    bodyMd: s.bodyMd,
    ownerKind: s.ownerKind,
    ownerTeamId: s.ownerKind === "department" ? s.ownerTeamId : null,
    ownerUserId: s.ownerKind === "agent" ? s.ownerUserId : null,
    ownerStakeholderRole: s.ownerKind === "stakeholder" ? s.ownerStakeholderRole : null,
    offsetDays: s.offsetDays,
    dueTime: s.dueTime || null,
    dependsOn: s.dependsOn,
    conditions: s.conditions,
    day1Blocking: s.day1Blocking,
    isApproval: s.isApproval,
  };
}

/** "3 business days before the start date, 09:00". */
function timingText(s: Pick<Step, "offsetDays" | "dueTime">, kind: Kind): string {
  const n = Math.abs(s.offsetDays);
  const day = s.offsetDays === 0 ? `On ${ANCHOR[kind]}` : `${n} business ${n === 1 ? "day" : "days"} ${s.offsetDays < 0 ? "before" : "after"} ${ANCHOR[kind]}`;
  return s.dueTime ? `${day}, ${s.dueTime}` : day;
}

/** Issues for one step, without the "tasks.<i>." prefix. */
function issuesFor(issues: Record<string, string>, index: number): Record<string, string> {
  const prefix = `tasks.${index}.`;
  return Object.fromEntries(Object.entries(issues).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
}

export function TemplateEditor({
  template,
  kind,
  options,
  viewingVersion,
}: {
  template: TemplateDto | null;
  kind: Kind;
  options: EditorOptions;
  /** Set when showing an older version: read-only, with a way to bring it back. */
  viewingVersion: number | null;
}) {
  const router = useRouter();
  const ids = useId();
  const [name, setName] = useState(template?.name ?? "");
  const [description, setDescription] = useState(template?.description ?? "");
  const [confidential, setConfidential] = useState(template?.confidentialDefault ?? false);
  const [steps, setSteps] = useState<Step[]>(() => (template ? template.tasks.map(toStep) : [blankStep([], options.departments)]));
  // Read-only (archived, or an older version) opens every step: the form is disabled, so its toggles are too.
  const [open, setOpen] = useState<Set<string>>(() => new Set(!template || template.archived || viewingVersion !== null ? steps.map((s) => s.uid) : []));
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [saving, start] = useTransition();

  // A save that makes a new version refreshes the page with it. Load its
  // steps into the form here rather than remounting the editor, so the
  // "Saved as version N" message stays on screen.
  const [shownVersion, setShownVersion] = useState(template?.version);
  if (template && template.version !== shownVersion) {
    const fresh = template.tasks.map(toStep);
    setShownVersion(template.version);
    setName(template.name);
    setDescription(template.description ?? "");
    setConfidential(template.confidentialDefault);
    setSteps(fresh);
    setOpen(new Set(template.archived || viewingVersion !== null ? fresh.map((s) => s.uid) : []));
    setIssues({});
  }

  const archived = template?.archived ?? false;
  const readOnly = archived || viewingVersion !== null;
  const people = new Map(options.people.map((p) => [p.id, p.name]));
  const departments = new Map(options.departments.map((d) => [d.id, d.label]));

  const ownerText = (s: Step) =>
    s.ownerKind === "department"
      ? (departments.get(s.ownerTeamId ?? "") ?? "Pick a department")
      : s.ownerKind === "agent"
        ? (people.get(s.ownerUserId ?? "") ?? "Pick a person")
        : s.ownerStakeholderRole
          ? ROLE_LABEL[s.ownerStakeholderRole]
          : "Pick a role";

  const update = (uid: string, patch: Partial<Step>) =>
    setSteps((all) => {
      const before = all.find((s) => s.uid === uid)!;
      let next = all.map((s) => (s.uid === uid ? { ...s, ...patch } : s));
      // A new step's key follows its title until the key is edited.
      if (patch.title !== undefined && before.keyFollowsTitle) {
        const taken = new Set(next.filter((s) => s.uid !== uid).map((s) => s.key));
        next = next.map((s) => (s.uid === uid ? { ...s, key: keyFrom(patch.title || "new step", taken) } : s));
      }
      // A renamed key is renamed in every step that waits for it.
      const after = next.find((s) => s.uid === uid)!;
      if (after.key !== before.key) {
        next = next.map((s) => ({ ...s, dependsOn: s.dependsOn.map((k) => (k === before.key ? after.key : k)) }));
      }
      return next;
    });

  const move = (index: number, by: -1 | 1) =>
    setSteps((all) => {
      const next = [...all];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });

  const remove = (uid: string) =>
    setSteps((all) => {
      const gone = all.find((s) => s.uid === uid)!;
      return all.filter((s) => s.uid !== uid).map((s) => ({ ...s, dependsOn: s.dependsOn.filter((k) => k !== gone.key) }));
    });

  const duplicate = (index: number) =>
    setSteps((all) => {
      const copy = { ...all[index], uid: newUid(), title: `${all[index].title} (copy)`, keyFollowsTitle: false };
      copy.key = keyFrom(copy.title, new Set(all.map((s) => s.key)));
      setOpen((o) => new Set(o).add(copy.uid));
      return [...all.slice(0, index + 1), copy, ...all.slice(index + 1)];
    });

  const add = () => {
    const step = blankStep(steps, options.departments);
    setSteps((all) => [...all, step]);
    setOpen((o) => new Set(o).add(step.uid));
  };

  const toggle = (uid: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });

  const save = () =>
    start(async () => {
      const result = await saveTemplateAction({
        id: template?.id,
        kind,
        name,
        description: description.trim() || null,
        confidentialDefault: confidential,
        tasks: steps.map(toInput),
      });
      setMessage({ ok: result.ok, text: result.message });
      if (!result.ok) {
        setIssues(result.issues);
        // Open every step with a problem.
        const bad = steps.filter((_, i) => Object.keys(issuesFor(result.issues, i)).length > 0).map((s) => s.uid);
        setOpen((o) => new Set([...o, ...bad]));
        return;
      }
      setIssues({});
      if (!template || viewingVersion !== null) router.replace(`/settings/runbooks/${result.data.id}`);
    });

  const archiveOrRestore = () =>
    start(async () => {
      if (!template) return;
      const result = archived ? await restoreTemplateAction(template.id) : await archiveTemplateAction(template.id);
      setMessage({ ok: result.ok, text: result.message });
      setConfirmArchive(false);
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
        <div className="min-w-0">
          <Link href="/settings/runbooks" className="text-[0.82rem] text-muted-foreground underline-offset-4 hover:underline">
            Runbooks
          </Link>
          <h2 className="mt-0.5 truncate text-lg">{template ? template.name : `New ${kind} template`}</h2>
        </div>
        {template && (
          <label className="flex items-center gap-2 text-[0.82rem] text-muted-foreground">
            <History aria-hidden className="size-4" />
            <span className="sr-only sm:not-sr-only">Version</span>
            <Select
              aria-label="Version"
              className="w-auto text-foreground"
              value={String(viewingVersion ?? template.version)}
              onChange={(e) => {
                const v = Number(e.target.value);
                router.push(v === template.version ? `/settings/runbooks/${template.id}` : `/settings/runbooks/${template.id}?version=${v}`);
              }}
            >
              {template.versions.map((v) => (
                <option key={v.version} value={v.version}>
                  v{v.version}
                  {v.version === template.version ? " (current)" : ""} · {new Date(v.savedAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}
                </option>
              ))}
            </Select>
          </label>
        )}
      </div>

      {viewingVersion !== null && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed px-4 py-3 text-[0.85rem]" role="note">
          <span>
            You&apos;re looking at version {viewingVersion}. Runbooks started from it still use these steps.
          </span>
          {!archived && (
            <Button type="button" variant="outline" className="press h-11 sm:h-8" disabled={saving} onClick={save}>
              <RotateCcw aria-hidden className="size-3.5" />
              Bring these steps back as v{(template?.version ?? 0) + 1}
            </Button>
          )}
        </div>
      )}
      {archived && (
        <p className="rounded-xl border border-dashed px-4 py-3 text-[0.85rem]" role="note">
          This template is archived: agents can&apos;t start new runbooks from it. Restore it to edit.
        </p>
      )}

      {message && <FormMessage tone={message.ok ? "success" : "error"}>{message.text}</FormMessage>}

      <fieldset disabled={readOnly} className="grid min-w-0 gap-5">
        <div className="grid gap-4 rounded-xl border bg-card p-3 sm:grid-cols-2 sm:p-4">
          <Field label="Name" htmlFor={`${ids}-name`} error={issues.name}>
            <Input id={`${ids}-name`} value={name} maxLength={120} placeholder="Standard onboarding" onChange={(e) => setName(e.target.value)} aria-invalid={!!issues.name || undefined} />
          </Field>
          <Field label="Description (optional)" htmlFor={`${ids}-description`} error={issues.description}>
            <Input id={`${ids}-description`} value={description} maxLength={500} placeholder="Who it's for" onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm sm:col-span-2">
            <Switch checked={confidential} onCheckedChange={setConfidential} className="mt-0.5" aria-label="Start runbooks as confidential" />
            <span>
              <span className="font-medium">Start runbooks as confidential</span>
              <span className="block text-[0.82rem] text-muted-foreground">
                Only admins, the person assigned and people added to a ticket see it and its steps. For urgent or sensitive exits.
              </span>
            </span>
          </label>
        </div>

        <section aria-labelledby={`${ids}-steps`}>
          <div className="mb-2 flex items-baseline justify-between gap-3">
            <h3 id={`${ids}-steps`} className="text-sm font-medium">
              Steps <span className="font-normal text-muted-foreground tabular-nums">({steps.length})</span>
            </h3>
            {issues.tasks && <p className="text-[0.8rem] text-destructive">{issues.tasks}</p>}
          </div>
          <ol className="grid gap-2">
            {steps.map((step, index) => {
              const stepIssues = issuesFor(issues, index);
              const expanded = open.has(step.uid);
              const others = steps.filter((s) => s.uid !== step.uid);
              const hasConditions = (("all" in step.conditions ? step.conditions.all : step.conditions.any) ?? []).length > 0;
              return (
                <li key={step.uid} className={cn("rounded-xl border bg-card", Object.keys(stepIssues).length > 0 && "border-destructive/50")}>
                  <div className="flex items-center gap-1 pr-1.5">
                    <button
                      type="button"
                      onClick={() => toggle(step.uid)}
                      aria-expanded={expanded}
                      aria-controls={`${ids}-step-${step.uid}`}
                      className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-xl px-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-default"
                    >
                      <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-out", expanded && "rotate-90")} />
                      <span className="w-5 shrink-0 font-mono text-[0.72rem] text-muted-foreground tabular-nums">{index + 1}</span>
                      <span className="min-w-0 flex-1">
                        <span className={cn("block truncate text-[0.88rem] font-medium", !step.title && "text-muted-foreground")}>{step.title || "Untitled step"}</span>
                        <span className="mt-0.5 block truncate text-[0.78rem] text-muted-foreground">
                          {ownerText(step)} · {timingText(step, kind)}
                        </span>
                      </span>
                      <span className="hidden shrink-0 gap-1 md:flex">
                        {step.dependsOn.length > 0 && <Tag>Waits for {step.dependsOn.length}</Tag>}
                        {hasConditions && <Tag>Conditional</Tag>}
                        {step.day1Blocking && kind === "onboarding" && <Tag tone="warn">Blocks Day 1</Tag>}
                        {step.isApproval && <Tag tone="link">Approval</Tag>}
                      </span>
                    </button>
                    {!readOnly && (
                      <span className="flex shrink-0">
                        <button type="button" className={ICON_BUTTON} aria-label={`Move step ${index + 1} up`} disabled={index === 0} onClick={() => move(index, -1)}>
                          <ArrowUp aria-hidden className="size-4" />
                        </button>
                        <button type="button" className={ICON_BUTTON} aria-label={`Move step ${index + 1} down`} disabled={index === steps.length - 1} onClick={() => move(index, 1)}>
                          <ArrowDown aria-hidden className="size-4" />
                        </button>
                      </span>
                    )}
                  </div>

                  {expanded && (
                    <div id={`${ids}-step-${step.uid}`} className="enter grid gap-4 border-t px-3 pt-3 pb-4 sm:px-4">
                      <div className="grid gap-4 sm:grid-cols-[1fr_14rem]">
                        <Field label="Title" htmlFor={`${ids}-${step.uid}-title`} error={stepIssues.title}>
                          <Input
                            id={`${ids}-${step.uid}-title`}
                            value={step.title}
                            maxLength={200}
                            placeholder="Order the laptop"
                            onChange={(e) => update(step.uid, { title: e.target.value })}
                            aria-invalid={!!stepIssues.title || undefined}
                          />
                        </Field>
                        <Field label="Key" htmlFor={`${ids}-${step.uid}-key`} hint="Used by other steps' dependencies" error={stepIssues.key}>
                          <Input
                            id={`${ids}-${step.uid}-key`}
                            value={step.key}
                            maxLength={60}
                            className="font-mono text-[0.8rem]"
                            onChange={(e) => update(step.uid, { key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"), keyFollowsTitle: false })}
                            aria-invalid={!!stepIssues.key || undefined}
                          />
                        </Field>
                      </div>

                      <Field label="Instructions (optional)" htmlFor={`${ids}-${step.uid}-body`} hint="Markdown. Shown on the step's ticket and in emailed task links." error={stepIssues.bodyMd}>
                        <Textarea id={`${ids}-${step.uid}-body`} value={step.bodyMd} rows={3} maxLength={20000} className="bg-card font-mono text-[0.8rem]" onChange={(e) => update(step.uid, { bodyMd: e.target.value })} />
                      </Field>

                      <div className="grid gap-4 sm:grid-cols-2">
                        <div className="grid content-start gap-1.5">
                          <Label htmlFor={`${ids}-${step.uid}-owner-kind`}>Owner</Label>
                          <div className="grid grid-cols-[8.5rem_1fr] gap-2">
                            <Select
                              id={`${ids}-${step.uid}-owner-kind`}
                              aria-label="Owner type"
                              value={step.ownerKind}
                              onChange={(e) => {
                                const ownerKind = e.target.value as OwnerKind;
                                update(step.uid, {
                                  ownerKind,
                                  ownerTeamId: ownerKind === "department" ? (step.ownerTeamId ?? options.departments[0]?.id ?? null) : step.ownerTeamId,
                                  ownerUserId: ownerKind === "agent" ? (step.ownerUserId ?? options.people[0]?.id ?? null) : step.ownerUserId,
                                  ownerStakeholderRole: ownerKind === "stakeholder" ? (step.ownerStakeholderRole ?? "manager") : step.ownerStakeholderRole,
                                });
                              }}
                            >
                              <option value="department">Department</option>
                              <option value="agent">Person</option>
                              <option value="stakeholder">Role</option>
                            </Select>
                            {step.ownerKind === "department" && (
                              <Select aria-label="Department" value={step.ownerTeamId ?? ""} onChange={(e) => update(step.uid, { ownerTeamId: e.target.value || null })} aria-invalid={!!stepIssues.owner || undefined}>
                                {options.departments.map((d) => (
                                  <option key={d.id} value={d.id}>
                                    {d.label}
                                  </option>
                                ))}
                              </Select>
                            )}
                            {step.ownerKind === "agent" && (
                              <Select aria-label="Person" value={step.ownerUserId ?? ""} onChange={(e) => update(step.uid, { ownerUserId: e.target.value || null })} aria-invalid={!!stepIssues.owner || undefined}>
                                {options.people.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name}
                                  </option>
                                ))}
                              </Select>
                            )}
                            {step.ownerKind === "stakeholder" && (
                              <Select aria-label="Role" value={step.ownerStakeholderRole ?? ""} onChange={(e) => update(step.uid, { ownerStakeholderRole: (e.target.value || null) as Role | null })} aria-invalid={!!stepIssues.owner || undefined}>
                                {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
                                  <option key={r} value={r}>
                                    {ROLE_LABEL[r]}
                                  </option>
                                ))}
                              </Select>
                            )}
                          </div>
                          <p className={cn("text-[0.8rem] leading-snug", stepIssues.owner ? "text-destructive" : "text-muted-foreground")}>
                            {stepIssues.owner ??
                              (step.ownerKind === "stakeholder"
                                ? "Gets an emailed link to mark the step done; no account needed."
                                : step.ownerKind === "department"
                                  ? "Lands in the department's queue."
                                  : "Assigned to this person.")}
                          </p>
                        </div>

                        <div className="grid content-start gap-1.5">
                          <Label htmlFor={`${ids}-${step.uid}-days`}>Due</Label>
                          <div className="flex flex-wrap items-center gap-2">
                            <Input
                              id={`${ids}-${step.uid}-days`}
                              type="number"
                              inputMode="numeric"
                              min={0}
                              max={260}
                              className="w-20 tabular-nums"
                              value={Math.abs(step.offsetDays)}
                              onChange={(e) => {
                                const n = Math.max(0, Math.min(260, Math.trunc(Number(e.target.value) || 0)));
                                update(step.uid, { offsetDays: step.offsetDays < 0 ? -n : n });
                              }}
                              aria-invalid={!!stepIssues.offsetDays || undefined}
                            />
                            <Select
                              aria-label="Before or after"
                              className="w-auto"
                              value={step.offsetDays < 0 ? "before" : "after"}
                              onChange={(e) => update(step.uid, { offsetDays: (e.target.value === "before" ? -1 : 1) * Math.abs(step.offsetDays) })}
                            >
                              <option value="before">days before</option>
                              <option value="after">days after</option>
                            </Select>
                            <span className="text-[0.82rem] text-muted-foreground">{ANCHOR[kind]}, at</span>
                            <Input
                              type="time"
                              aria-label="Time (optional)"
                              className="w-28"
                              value={step.dueTime ?? ""}
                              onChange={(e) => update(step.uid, { dueTime: e.target.value || null })}
                              aria-invalid={!!stepIssues.dueTime || undefined}
                            />
                          </div>
                          <p className={cn("text-[0.8rem] leading-snug", stepIssues.offsetDays || stepIssues.dueTime ? "text-destructive" : "text-muted-foreground")}>
                            {stepIssues.offsetDays ?? stepIssues.dueTime ?? `${timingText(step, kind)}. No time: close of business.`}
                          </p>
                        </div>
                      </div>

                      {others.length > 0 && (
                        <fieldset className="grid gap-1.5">
                          <legend className="mb-1.5 text-[0.82rem]">Waits for</legend>
                          <div className="flex flex-wrap gap-1.5">
                            {others.map((o) => {
                              const on = step.dependsOn.includes(o.key);
                              return (
                                <label
                                  key={o.uid}
                                  className={cn(
                                    "press inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-[0.8rem] transition-colors duration-150 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50 sm:min-h-8",
                                    on ? "border-foreground/40 bg-secondary text-foreground" : "text-muted-foreground",
                                  )}
                                >
                                  <input
                                    type="checkbox"
                                    className="size-3.5 accent-foreground"
                                    checked={on}
                                    onChange={() => update(step.uid, { dependsOn: on ? step.dependsOn.filter((k) => k !== o.key) : [...step.dependsOn, o.key] })}
                                  />
                                  {o.title || o.key}
                                </label>
                              );
                            })}
                          </div>
                          <p className={cn("text-[0.8rem] leading-snug", stepIssues.dependsOn ? "text-destructive" : "text-muted-foreground")}>
                            {stepIssues.dependsOn ?? "The step stays blocked until these are done."}
                          </p>
                        </fieldset>
                      )}

                      <div className="grid gap-1.5">
                        <span className="text-[0.82rem]">Only include this step when</span>
                        <div className="rounded-lg border bg-background/60 p-2.5 sm:p-3">
                          <ConditionBuilder
                            value={step.conditions}
                            onChange={(c) => update(step.uid, { conditions: c })}
                            fields={options.fields}
                            issues={Object.fromEntries(Object.entries(stepIssues).filter(([k]) => k.startsWith("conditions.")).map(([k, v]) => [k.slice("conditions.".length), v]))}
                            idPrefix={`${ids}-${step.uid}-cond`}
                            noChanges
                            noun="runbook"
                          />
                        </div>
                        {stepIssues.conditions && <p className="text-[0.8rem] text-destructive">{stepIssues.conditions}</p>}
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        {kind === "onboarding" && (
                          <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
                            <Switch checked={step.day1Blocking} onCheckedChange={(on) => update(step.uid, { day1Blocking: on })} className="mt-0.5" aria-label="Blocks Day 1" />
                            <span>
                              <span className="font-medium">Blocks Day 1</span>
                              <span className="block text-[0.82rem] text-muted-foreground">The person can&apos;t start work without it; an open one marks the runbook at risk.</span>
                            </span>
                          </label>
                        )}
                        <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
                          <Switch checked={step.isApproval} onCheckedChange={(on) => update(step.uid, { isApproval: on })} className="mt-0.5" aria-label="Needs an approval" />
                          <span>
                            <span className="font-medium">Needs an approval</span>
                            <span className="block text-[0.82rem] text-muted-foreground">The owner approves or rejects; steps waiting on it only go ahead when it&apos;s approved.</span>
                          </span>
                        </label>
                      </div>

                      {!readOnly && (
                        <div className="flex flex-wrap justify-end gap-1 border-t pt-3">
                          <Button type="button" variant="ghost" className="press h-11 sm:h-8" onClick={() => duplicate(index)}>
                            <Copy aria-hidden className="size-3.5" />
                            Duplicate
                          </Button>
                          <Button type="button" variant="ghost" className="press h-11 text-destructive sm:h-8" disabled={steps.length === 1} onClick={() => remove(step.uid)}>
                            <Trash2 aria-hidden className="size-3.5" />
                            Remove step
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          {!readOnly && (
            <button
              type="button"
              onClick={add}
              className={cn(
                "press mt-2 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-dashed text-[0.85rem] text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                HOVER,
              )}
            >
              <Plus aria-hidden className="size-4" />
              Add a step
            </button>
          )}
        </section>
      </fieldset>

      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        {!readOnly && (
          <Button type="submit" className="press h-11 sm:h-9" disabled={saving}>
            {saving ? "Saving…" : template ? "Save template" : "Create template"}
          </Button>
        )}
        {template &&
          viewingVersion === null &&
          (archived ? (
            <Button type="button" variant="outline" className="press h-11 sm:h-9" disabled={saving} onClick={archiveOrRestore}>
              <RotateCcw aria-hidden className="size-4" />
              Restore template
            </Button>
          ) : confirmArchive ? (
            <span className="ml-auto flex flex-wrap items-center gap-2 text-[0.82rem]">
              Archive it? Runbooks already running carry on.
              <Button type="button" variant="destructive" className="press h-11 sm:h-8" disabled={saving} onClick={archiveOrRestore}>
                Archive template
              </Button>
              <Button type="button" variant="ghost" className="press h-11 sm:h-8" onClick={() => setConfirmArchive(false)}>
                Keep it
              </Button>
            </span>
          ) : (
            <Button type="button" variant="ghost" className="press ml-auto h-11 sm:h-9" onClick={() => setConfirmArchive(true)}>
              <Archive aria-hidden className="size-4" />
              Archive
            </Button>
          ))}
      </div>
    </form>
  );
}

function Tag({ children, tone }: { children: React.ReactNode; tone?: "warn" | "link" }) {
  return (
    <span
      className={cn(
        "rounded-md px-1.5 py-0.5 text-[0.7rem] whitespace-nowrap",
        tone === "warn" ? "bg-warning-soft text-warning" : tone === "link" ? "bg-link/10 text-link" : "bg-secondary text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}
