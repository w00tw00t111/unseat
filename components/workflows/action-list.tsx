"use client";

// The "Then" editor: what a rule does to a matching ticket, in order.
// Controlled (value + onChange), like the condition builder.

import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { Input, Select } from "@/components/shell/form-controls";
import { Textarea } from "@/components/ui/textarea";
import type { FieldInfo } from "@/lib/workflows/conditions";
import { ACTION_LABELS, AI_STEPS, MAX_ACTIONS, SETTABLE_BUILTINS, type WorkflowAction, type WorkflowActionType, type WorkflowTrigger } from "@/lib/workflows/rule";
import { TEMPLATE_PLACEHOLDERS, TRIGGER_PLACEHOLDERS } from "@/lib/workflows/template";
import { cn } from "@/lib/utils";
import { defaultValue, ValuePicker, type Agent } from "./value-picker";

type Props = {
  value: WorkflowAction[];
  onChange: (next: WorkflowAction[]) => void;
  fields: FieldInfo[];
  agents: Agent[];
  aiStepAvailable: boolean;
  /** The rule's trigger (some actions explain how they interact with it). */
  trigger?: WorkflowTrigger;
  /** Server issues keyed "actions.<index>". */
  issues?: Record<string, string>;
};

/** Fields a set_field action can change: status, priority, category, department and active custom fields. */
function settableFields(fields: FieldInfo[]): FieldInfo[] {
  return fields.filter((f) => (SETTABLE_BUILTINS as readonly string[]).includes(f.field) || (f.custom && !f.archived));
}

function newAction(type: WorkflowActionType, fields: FieldInfo[], agents: Agent[]): WorkflowAction {
  switch (type) {
    case "set_field": {
      const field = settableFields(fields).find((f) => f.field === "priority") ?? settableFields(fields)[0];
      return { type, field: field.field, value: (defaultValue(field, "eq", agents) ?? "") as never };
    }
    case "assign":
      return { type, agent_id: agents[0]?.id ?? "" };
    case "add_tag":
      return { type, tag: "" };
    case "add_note":
    case "send_reply_template":
      return { type, body: "" };
    case "run_ai_step":
      return { type, step: "triage" };
  }
}

export function ActionList({ value, onChange, fields, agents, aiStepAvailable, trigger, issues = {} }: Props) {
  const types = (Object.keys(ACTION_LABELS) as WorkflowActionType[]).filter((t) => t !== "run_ai_step" || aiStepAvailable);
  const settable = settableFields(fields);
  const customKeys = fields.filter((f) => f.custom && !f.archived).map((f) => `{{${f.field}}}`);

  const replace = (index: number, next: WorkflowAction) => onChange(value.map((a, i) => (i === index ? next : a)));
  const move = (from: number, to: number) => {
    const next = [...value];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    onChange(next);
  };

  return (
    <div className="grid gap-2">
      {value.length === 0 && (
        <p className="rounded-lg bg-secondary/60 px-3 py-2 text-[0.82rem] text-muted-foreground">Add at least one action.</p>
      )}
      <ol className="grid gap-2">
        {value.map((action, index) => {
          const n = index + 1;
          const issue = issues[`actions.${index}`];
          return (
            <li key={index} className={cn("grid gap-2 rounded-lg border bg-background/60 p-2.5 sm:p-3", issue && "border-destructive/50")}>
              <div className="flex items-center gap-1.5">
                <span className="grid size-6 shrink-0 place-items-center rounded-full bg-secondary font-mono text-[0.7rem] text-muted-foreground" aria-hidden>
                  {n}
                </span>
                <Select
                  aria-label={`What action ${n} does`}
                  value={action.type}
                  onChange={(e) => replace(index, newAction(e.target.value as WorkflowActionType, fields, agents))}
                  className="max-w-xs"
                >
                  {types.map((t) => (
                    <option key={t} value={t}>
                      {ACTION_LABELS[t]}
                    </option>
                  ))}
                </Select>
                <div className="ml-auto flex">
                  <button type="button" className={ICON_BUTTON} disabled={index === 0} onClick={() => move(index, index - 1)} aria-label={`Move action ${n} up`}>
                    <ArrowUp aria-hidden className="size-4" />
                  </button>
                  <button
                    type="button"
                    className={ICON_BUTTON}
                    disabled={index === value.length - 1}
                    onClick={() => move(index, index + 1)}
                    aria-label={`Move action ${n} down`}
                  >
                    <ArrowDown aria-hidden className="size-4" />
                  </button>
                  <button type="button" className={ICON_BUTTON} onClick={() => onChange(value.filter((_, i) => i !== index))} aria-label={`Remove action ${n}`}>
                    <X aria-hidden className="size-4" />
                  </button>
                </div>
              </div>

              {action.type === "set_field" && (
                <div className="grid gap-1.5 sm:grid-cols-[minmax(9rem,1fr)_auto_minmax(9rem,1.5fr)] sm:items-start">
                  <Select
                    aria-label={`Field for action ${n}`}
                    value={action.field}
                    onChange={(e) => {
                      const field = settable.find((f) => f.field === e.target.value)!;
                      replace(index, { type: "set_field", field: field.field, value: (defaultValue(field, "eq", agents) ?? "") as never });
                    }}
                  >
                    {settable.map((f) => (
                      <option key={f.field} value={f.field}>
                        {f.label}
                      </option>
                    ))}
                  </Select>
                  <span className="hidden h-9 items-center text-[0.82rem] text-muted-foreground sm:flex">to</span>
                  {(() => {
                    const field = settable.find((f) => f.field === action.field);
                    if (!field) return <p className="text-[0.82rem] text-destructive">This field no longer exists.</p>;
                    return (
                      <ValuePicker
                        id={`action-${index}-value`}
                        field={field}
                        op="eq"
                        value={action.value}
                        onChange={(v) => replace(index, { ...action, value: (v ?? null) as never })}
                        agents={agents}
                        invalid={!!issue}
                        label={`New value for action ${n}`}
                      />
                    );
                  })()}
                </div>
              )}

              {action.type === "assign" && (
                <Select aria-label={`Person for action ${n}`} value={action.agent_id} onChange={(e) => replace(index, { ...action, agent_id: e.target.value })}>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name || a.email}
                    </option>
                  ))}
                </Select>
              )}

              {action.type === "add_tag" && (
                <Input
                  aria-label={`Tag for action ${n}`}
                  placeholder="network"
                  value={action.tag}
                  maxLength={50}
                  onChange={(e) => replace(index, { ...action, tag: e.target.value })}
                />
              )}

              {(action.type === "add_note" || action.type === "send_reply_template") && (
                <div className="grid gap-1.5">
                  <Textarea
                    aria-label={action.type === "add_note" ? `Note for action ${n}` : `Reply for action ${n}`}
                    aria-invalid={!!issue || undefined}
                    rows={3}
                    className="bg-card"
                    placeholder={action.type === "add_note" ? "Routed to the network team." : "Hi {{requester.name}}, thanks for writing in about {{ticket.subject}}…"}
                    value={action.body}
                    onChange={(e) => replace(index, { ...action, body: e.target.value })}
                  />
                  <p className="text-[0.75rem] leading-relaxed text-muted-foreground">
                    {action.type === "send_reply_template" ? "Emailed to the requester. " : "Only agents see notes. "}
                    Placeholders:{" "}
                    {[...TEMPLATE_PLACEHOLDERS, ...((trigger && TRIGGER_PLACEHOLDERS[trigger]) ?? []), ...customKeys].map((p, i) => (
                      <code key={p} className="font-mono text-[0.72rem]">
                        {i > 0 && " "}
                        {p}
                      </code>
                    ))}
                  </p>
                </div>
              )}

              {action.type === "run_ai_step" && (
                <Select aria-label={`AI step for action ${n}`} value={action.step} onChange={(e) => replace(index, { ...action, step: e.target.value as (typeof AI_STEPS)[number] })}>
                  {AI_STEPS.map((step) => (
                    <option key={step} value={step}>
                      {step.charAt(0).toUpperCase() + step.slice(1)}
                    </option>
                  ))}
                </Select>
              )}
              {action.type === "run_ai_step" && (
                <p className="text-[0.78rem] text-muted-foreground">
                  {action.step === "triage" && trigger === "ticket.created"
                    ? "New tickets are already triaged by the AI, so this runs it a second time (and costs a second AI call)."
                    : "Runs in the background right after the rule, as soon as the AI is free. Drafts are never sent."}
                </p>
              )}

              {issue && (
                <p role="alert" className="text-[0.78rem] text-destructive">
                  {issue}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      {value.length < MAX_ACTIONS && (
        <div>
          <button type="button" onClick={() => onChange([...value, newAction("set_field", fields, agents)])} className={ADD_BUTTON}>
            <Plus aria-hidden className="size-3.5" />
            Add action
          </button>
        </div>
      )}
    </div>
  );
}

const ICON_BUTTON =
  "press grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-30 sm:size-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground";

const ADD_BUTTON =
  "press inline-flex h-11 items-center gap-1 rounded-lg px-2.5 text-[0.82rem] font-medium text-link outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary";
