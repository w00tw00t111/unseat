"use client";

// One rule, as a form: When (trigger) / If (conditions) / Then (actions).
// The server validates with the same schemas the engine runs, and its
// issues come back keyed by path ("conditions.all.1", "actions.0") so each
// one shows next to the row it's about.

import { Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  deleteWorkflowAction,
  dryRunWorkflowAction,
  saveWorkflowAction,
} from "@/app/(app)/settings/workflows/actions";
import { Field, FormMessage, Input, Select } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { DryRunResult, WorkflowCatalog, WorkflowDto } from "@/lib/services/workflows";
import type { Conditions } from "@/lib/workflows/conditions";
import { TRIGGER_LABELS, type WorkflowAction, type WorkflowTrigger } from "@/lib/workflows/rule";
import { ActionList } from "./action-list";
import { ConditionBuilder } from "./condition-builder";

type Draft = {
  name: string;
  enabled: boolean;
  trigger: WorkflowTrigger;
  conditions: Conditions;
  actions: WorkflowAction[];
  stopProcessing: boolean;
};

const BLANK: Draft = {
  name: "",
  enabled: true,
  trigger: "ticket.created",
  conditions: { all: [] },
  actions: [{ type: "set_field", field: "priority", value: "high" }],
  stopProcessing: false,
};

/** Issues for one part, with that part's prefix removed ("conditions.all.0" → "all.0"). */
function issuesUnder(issues: Record<string, string>, prefix: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(issues)
      .filter(([key]) => key.startsWith(`${prefix}.`))
      .map(([key, message]) => [key.slice(prefix.length + 1), message]),
  );
}

export function WorkflowForm({ workflow, catalog }: { workflow: WorkflowDto | null; catalog: WorkflowCatalog }) {
  const router = useRouter();
  const [draft, setDraft] = useState<Draft>(
    workflow
      ? {
          name: workflow.name,
          enabled: workflow.enabled,
          trigger: workflow.trigger,
          conditions: workflow.conditions,
          actions: workflow.actions,
          stopProcessing: workflow.stopProcessing,
        }
      : BLANK,
  );
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dryRun, setDryRun] = useState<DryRunResult | null>(null);
  const [saving, startSave] = useTransition();
  const [checking, startCheck] = useTransition();

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  const save = () =>
    startSave(async () => {
      const result = await saveWorkflowAction({ ...draft, id: workflow?.id });
      setIssues(result.ok ? {} : result.issues);
      setMessage({ ok: result.ok, text: result.message });
      if (result.ok && !workflow && result.workflow) router.replace(`/settings/workflows/${result.workflow.id}`);
    });

  const remove = () =>
    startSave(async () => {
      if (!workflow) return;
      const result = await deleteWorkflowAction(workflow.id);
      if (result.ok) router.replace("/settings/workflows");
      else setMessage({ ok: false, text: result.message });
    });

  const check = () =>
    startCheck(async () => {
      const result = await dryRunWorkflowAction(draft.conditions);
      if (result.ok) {
        setDryRun(result.result);
        setIssues((current) => Object.fromEntries(Object.entries(current).filter(([k]) => !k.startsWith("conditions."))));
      } else {
        setDryRun(null);
        setIssues((current) => ({ ...current, ...result.issues }));
        setMessage({ ok: false, text: result.message });
      }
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
          <Link href="/settings/workflows" className="text-[0.82rem] text-muted-foreground underline-offset-4 hover:underline">
            Workflows
          </Link>
          <h2 className="mt-0.5 text-lg">{workflow ? workflow.name : "New rule"}</h2>
        </div>
        <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm">
          <Switch checked={draft.enabled} onCheckedChange={(on) => set("enabled", on)} aria-label="Rule is on" />
          {draft.enabled ? "On" : "Off"}
        </label>
      </div>

      {message && <FormMessage tone={message.ok ? "success" : "error"}>{message.text}</FormMessage>}

      <Field label="Name" htmlFor="workflow-name" error={issues.name}>
        <Input
          id="workflow-name"
          value={draft.name}
          maxLength={200}
          placeholder="Route VPN issues to the network team"
          aria-invalid={!!issues.name || undefined}
          onChange={(e) => set("name", e.target.value)}
        />
      </Field>

      <Section step="When" title="Something happens to a ticket">
        <Select aria-label="Trigger" value={draft.trigger} onChange={(e) => set("trigger", e.target.value as WorkflowTrigger)} className="max-w-sm">
          {(Object.keys(TRIGGER_LABELS) as WorkflowTrigger[]).map((t) => (
            <option key={t} value={t}>
              {TRIGGER_LABELS[t]}
            </option>
          ))}
        </Select>
      </Section>

      <Section step="If" title="The ticket matches">
        <ConditionBuilder
          value={draft.conditions}
          onChange={(c) => set("conditions", c)}
          fields={catalog.fields}
          agents={catalog.agents}
          issues={issuesUnder(issues, "conditions")}
        />
        <div className="mt-3 border-t pt-3">
          <Button type="button" variant="outline" className="press h-11 sm:h-8" onClick={check} disabled={checking}>
            {checking ? "Checking…" : "Check recent tickets"}
          </Button>
          {dryRun && <DryRunPanel result={dryRun} />}
        </div>
      </Section>

      <Section step="Then" title="Do this, in order">
        <ActionList
          value={draft.actions}
          onChange={(a) => set("actions", a)}
          fields={catalog.fields}
          agents={catalog.agents}
          aiStepAvailable={catalog.aiStepAvailable}
          trigger={draft.trigger}
          issues={issues}
        />
        {issues.actions && <p className="mt-2 text-[0.78rem] text-destructive">{issues.actions}</p>}
      </Section>

      <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
        <Switch checked={draft.stopProcessing} onCheckedChange={(on) => set("stopProcessing", on)} className="mt-0.5" aria-label="Stop after this rule" />
        <span>
          <span className="font-medium">Stop after this rule</span>
          <span className="block text-[0.82rem] text-muted-foreground">When it matches, rules further down the list don&apos;t run for this event.</span>
        </span>
      </label>

      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        <Button type="submit" className="press h-11 sm:h-9" disabled={saving}>
          {saving ? "Saving…" : workflow ? "Save rule" : "Create rule"}
        </Button>
        {workflow &&
          (confirmDelete ? (
            <span className="ml-auto flex flex-wrap items-center gap-2 text-[0.82rem]">
              Delete this rule? Timelines keep their history.
              <Button type="button" variant="destructive" className="press h-11 sm:h-8" onClick={remove} disabled={saving}>
                Delete rule
              </Button>
              <Button type="button" variant="ghost" className="press h-11 sm:h-8" onClick={() => setConfirmDelete(false)}>
                Keep it
              </Button>
            </span>
          ) : (
            <Button type="button" variant="ghost" className="press ml-auto h-11 text-destructive sm:h-9" onClick={() => setConfirmDelete(true)}>
              <Trash2 aria-hidden className="size-4" />
              Delete rule
            </Button>
          ))}
      </div>
    </form>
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

function DryRunPanel({ result }: { result: DryRunResult }) {
  return (
    <div className="enter mt-3 grid gap-2" role="status">
      <p className="text-[0.82rem]">
        <span className="font-medium tabular-nums">{result.matches.length}</span> of the last{" "}
        <span className="tabular-nums">{result.checked}</span> tickets would match.
        {result.usesChangedTo && (
          <span className="text-muted-foreground"> &ldquo;Changed to&rdquo; needs a real update, so it never matches here.</span>
        )}
      </p>
      {result.matches.length > 0 && (
        <ul className="max-h-60 divide-y overflow-y-auto rounded-lg border bg-background/60">
          {result.matches.map((m) => (
            <li key={m.number}>
              <Link
                href={`/tickets/${m.number}`}
                className="flex items-baseline gap-2 px-3 py-2 text-[0.82rem] outline-none focus-visible:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary"
              >
                <span className="font-mono text-[0.75rem] text-muted-foreground tabular-nums">#{m.number}</span>
                <span className="min-w-0 flex-1 truncate">{m.subject}</span>
                <span className="text-[0.75rem] text-muted-foreground">{m.status}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
