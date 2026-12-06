"use client";

// The "If" editor: groups of field / operator / value rows, nested up to
// three deep. A controlled component (value + onChange) with no form of its
// own, so the workflow builder and the SLA policy editor both use it and
// post its JSON. Operators and value boxes follow each field's type
// (lib/workflows/conditions.ts), the same rules the server checks on save.

import { Plus, X } from "lucide-react";
import { Select } from "@/components/shell/form-controls";
import {
  MAX_GROUP_DEPTH,
  OP_LABELS,
  OPS_BY_TYPE,
  WATCH_ONLY_FIELDS,
  type Condition,
  type ConditionGroup,
  type ConditionNode,
  type Conditions,
  type FieldInfo,
  type Op,
} from "@/lib/workflows/conditions";
import { cn } from "@/lib/utils";
import { defaultValue, ValuePicker, type Agent } from "./value-picker";

type Props = {
  value: Conditions;
  onChange: (next: Conditions) => void;
  /** Fields to offer (from the workflows catalog). */
  fields: FieldInfo[];
  agents?: Agent[];
  /** Server issues keyed by path, e.g. { "all.1": "Enter a number." }. */
  issues?: Record<string, string>;
  /** Keeps ids unique when two builders share a page. */
  idPrefix?: string;
  /** Saved views: offer "Me", "My departments" and "days ago" values, and hide "changed to" (a list has no changes). */
  allowTokens?: boolean;
  /** Hide "changed to" without offering tokens (runbook template steps: there's no change to look at). */
  noChanges?: boolean;
  /** What the conditions pick out, for the empty-state wording ("every ticket matches"). */
  noun?: string;
};

const isGroup = (node: ConditionNode): node is ConditionGroup => "all" in node || "any" in node;
const kindOf = (group: ConditionGroup): "all" | "any" => ("all" in group ? "all" : "any");
const itemsOf = (group: ConditionGroup) => ("all" in group ? group.all : group.any);
const withItems = (kind: "all" | "any", items: ConditionNode[]): ConditionGroup => (kind === "all" ? { all: items } : { any: items });

/**
 * Operators for a field. Priority-like enums get gt/lt only when ordered;
 * "Last updated" and "SLA" can't be watched for a change.
 */
export function opsFor(field: FieldInfo, forViews = false): readonly Op[] {
  let ops = OPS_BY_TYPE[field.type];
  if (field.type === "enum" && !field.ordered) ops = ops.filter((op) => op !== "gt" && op !== "lt");
  // "Changed to" needs a change to look at: a list of tickets (a view) has none.
  if (forViews || WATCH_ONLY_FIELDS.has(field.field)) ops = ops.filter((op) => op !== "changed_to");
  return ops;
}

/** Friendlier operator names for some types ("is after" for dates). */
function opLabel(field: FieldInfo, op: Op): string {
  if (field.type === "date" && op === "gt") return "is after";
  if (field.type === "date" && op === "lt") return "is before";
  if (field.type === "enum" && op === "gt") return "is higher than";
  if (field.type === "enum" && op === "lt") return "is lower than";
  if (field.type === "list" && op === "eq") return "is exactly";
  return OP_LABELS[op];
}

export function ConditionBuilder({
  value,
  onChange,
  fields,
  agents = [],
  issues = {},
  idPrefix = "cond",
  allowTokens = false,
  noChanges = false,
  noun = "ticket",
}: Props) {
  const byField = new Map(fields.map((f) => [f.field, f]));
  const noChangedTo = allowTokens || noChanges;

  function newCondition(): Condition {
    const field = fields.find((f) => f.field === "subject") ?? fields[0];
    const op = opsFor(field, noChangedTo)[0];
    return { field: field.field, op, value: defaultValue(field, op, agents) as Condition["value"] };
  }

  function renderGroup(group: ConditionGroup, path: string, depth: number, update: (next: ConditionGroup) => void, remove?: () => void) {
    const kind = kindOf(group);
    const items = itemsOf(group);
    const setItems = (next: ConditionNode[]) => update(withItems(kind, next));
    const groupId = `${idPrefix}-${path.replace(/\./g, "-") || "root"}`;

    return (
      <div
        role="group"
        aria-labelledby={`${groupId}-label`}
        className={cn("grid gap-2", depth > 1 && "rounded-lg border border-dashed bg-background/60 p-2.5 sm:p-3")}
      >
        <div className="flex flex-wrap items-center gap-2 text-[0.82rem] text-muted-foreground">
          <span id={`${groupId}-label`}>{depth === 1 ? "Match" : `Any ${noun} where`}</span>
          <Select
            aria-label={depth === 1 ? "How conditions combine" : "How this group combines"}
            className="w-auto text-foreground"
            value={kind}
            onChange={(e) => update(withItems(e.target.value as "all" | "any", items))}
          >
            <option value="all">all of these</option>
            <option value="any">any of these</option>
          </Select>
          {remove && (
            <button type="button" onClick={remove} className={cn(ICON_BUTTON, "ml-auto")} aria-label="Remove this group">
              <X aria-hidden className="size-4" />
            </button>
          )}
        </div>

        {items.length === 0 && (
          <p className="rounded-lg bg-secondary/60 px-3 py-2 text-[0.82rem] text-muted-foreground">
            {depth === 1 ? `No conditions yet, so every ${noun} matches.` : `Empty group: it matches every ${noun}.`}
          </p>
        )}

        <ol className="grid gap-2">
          {items.map((node, index) => {
            const here = `${path}${path ? "." : ""}${kind}.${index}`;
            const replace = (next: ConditionNode) => setItems(items.map((n, i) => (i === index ? next : n)));
            const drop = () => setItems(items.filter((_, i) => i !== index));
            return (
              <li key={here} className="grid gap-1">
                {isGroup(node)
                  ? renderGroup(node, here, depth + 1, replace, drop)
                  : renderCondition(node, here, index, replace, drop)}
              </li>
            );
          })}
        </ol>

        <div className="flex flex-wrap gap-1.5">
          <button type="button" onClick={() => setItems([...items, newCondition()])} className={ADD_BUTTON}>
            <Plus aria-hidden className="size-3.5" />
            Add condition
          </button>
          {depth < MAX_GROUP_DEPTH && (
            <button type="button" onClick={() => setItems([...items, { any: [newCondition()] }])} className={ADD_BUTTON}>
              <Plus aria-hidden className="size-3.5" />
              Add group
            </button>
          )}
        </div>
      </div>
    );
  }

  function renderCondition(condition: Condition, path: string, index: number, update: (next: Condition) => void, remove: () => void) {
    // A rule may name a field that's since been archived: keep showing it.
    const field = byField.get(condition.field) ?? { field: condition.field, label: `${condition.field} (archived)`, type: "text" as const, custom: true };
    const ops = opsFor(field, noChangedTo);
    const issue = issues[path];
    const id = `${idPrefix}-${path.replace(/\./g, "-")}`;
    const n = index + 1;

    return (
      <>
        <div className="grid grid-cols-[1fr_auto] gap-1.5 sm:grid-cols-[minmax(9rem,1.1fr)_minmax(8rem,0.9fr)_minmax(9rem,1.4fr)_auto] sm:items-start">
          <Select
            aria-label={`Field for condition ${n}`}
            value={condition.field}
            onChange={(e) => {
              const next = byField.get(e.target.value)!;
              const op = opsFor(next, noChangedTo).includes(condition.op) ? condition.op : opsFor(next, noChangedTo)[0];
              update({ field: next.field, op, value: defaultValue(next, op, agents) as Condition["value"] });
            }}
            className="col-span-1"
          >
            {!byField.has(condition.field) && <option value={condition.field}>{field.label}</option>}
            <optgroup label="Ticket">
              {fields.filter((f) => !f.custom).map((f) => (
                <option key={f.field} value={f.field}>
                  {f.label}
                </option>
              ))}
            </optgroup>
            {fields.some((f) => f.custom) && (
              <optgroup label="Custom fields">
                {fields.filter((f) => f.custom).map((f) => (
                  <option key={f.field} value={f.field}>
                    {f.label}
                  </option>
                ))}
              </optgroup>
            )}
          </Select>
          <button type="button" onClick={remove} className={cn(ICON_BUTTON, "sm:order-last")} aria-label={`Remove condition ${n}`}>
            <X aria-hidden className="size-4" />
          </button>
          <Select
            aria-label={`Operator for condition ${n}`}
            value={condition.op}
            onChange={(e) => {
              const op = e.target.value as Op;
              update({ ...condition, op, value: defaultValue(field, op, agents) as Condition["value"] });
            }}
            className="col-span-2 sm:col-span-1"
          >
            {ops.map((op) => (
              <option key={op} value={op}>
                {opLabel(field, op)}
              </option>
            ))}
          </Select>
          <div className="col-span-2 sm:col-span-1">
            <ValuePicker
              id={id}
              field={field}
              op={condition.op}
              value={condition.value}
              allowTokens={allowTokens}
              onChange={(v) => update({ ...condition, value: v as Condition["value"] })}
              agents={agents}
              invalid={!!issue}
              label={`Value for condition ${n}`}
            />
          </div>
        </div>
        {issue && (
          <p role="alert" className="text-[0.78rem] text-destructive">
            {issue}
          </p>
        )}
      </>
    );
  }

  return renderGroup(value, "", 1, onChange);
}

const ICON_BUTTON =
  "press grid size-11 shrink-0 place-items-center rounded-lg text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:size-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground";

const ADD_BUTTON =
  "press inline-flex h-11 items-center gap-1 rounded-lg px-2.5 text-[0.82rem] font-medium text-link outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary";
