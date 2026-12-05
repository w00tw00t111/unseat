"use client";

// The /settings/workflows list: rules in the order they run. Turn a rule on
// or off, move it up or down, or open it. Changes show at once and are saved
// in the background; if saving fails, the saved state comes back.
//
// While a save is on its way the list says "Saving…", and leaving the page
// (reload, close the tab) asks first: Next.js sends one save at a time, so a
// quick move that's still waiting its turn would otherwise be lost.

import { ArrowDown, ArrowUp, Plus, Workflow } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { reorderWorkflowsAction, setWorkflowEnabledAction } from "@/app/(app)/settings/workflows/actions";
import { Switch } from "@/components/ui/switch";
import type { WorkflowDto } from "@/lib/services/workflows";
import { fieldsUsed } from "@/lib/workflows/conditions";
import { TRIGGER_LABELS } from "@/lib/workflows/rule";
import { cn } from "@/lib/utils";

function countConditions(workflow: WorkflowDto): number {
  const walk = (node: unknown): number =>
    node && typeof node === "object" && ("all" in node || "any" in node)
      ? (Object.values(node)[0] as unknown[]).reduce<number>((n, child) => n + walk(child), 0)
      : 1;
  return walk(workflow.conditions);
}

function summary(workflow: WorkflowDto): string {
  const conditions = countConditions(workflow);
  const parts = [
    conditions === 0 ? "every ticket" : `${conditions} condition${conditions === 1 ? "" : "s"} on ${fieldsUsed(workflow.conditions).length === 1 ? "1 field" : `${fieldsUsed(workflow.conditions).length} fields`}`,
    `${workflow.actions.length} action${workflow.actions.length === 1 ? "" : "s"}`,
  ];
  if (workflow.stopProcessing) parts.push("stops later rules");
  return parts.join(" · ");
}

export function WorkflowsManager({ workflows }: { workflows: WorkflowDto[] }) {
  // Local copy so moves and toggles show before the server confirms; reset
  // when the saved list changes (React's "adjust state on prop change").
  const savedKey = workflows.map((w) => `${w.id}:${w.enabled}`).join();
  const [list, setList] = useState(workflows);
  const [listKey, setListKey] = useState(savedKey);
  if (listKey !== savedKey) {
    setListKey(savedKey);
    setList(workflows);
  }
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, start] = useTransition();

  // Ask before a full page unload while a save is still pending. (Moving to
  // another page inside the app doesn't cancel it.)
  useEffect(() => {
    if (!saving) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saving]);

  const move = (from: number, to: number) => {
    const next = [...list];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    setList(next);
    start(async () => {
      const result = await reorderWorkflowsAction(next.map((w) => w.id));
      setStatus({ ok: result.ok, text: result.ok ? `Moved "${item.name}"` : result.message });
      if (!result.ok) setList(workflows);
    });
  };

  const toggle = (workflow: WorkflowDto, enabled: boolean) => {
    setList((current) => current.map((w) => (w.id === workflow.id ? { ...w, enabled } : w)));
    start(async () => {
      const result = await setWorkflowEnabledAction(workflow.id, enabled);
      setStatus({ ok: result.ok, text: result.message });
      if (!result.ok) setList(workflows);
    });
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-xl">
          <h2 className="text-lg">Workflows</h2>
          <p className="mt-1 text-[0.88rem] text-muted-foreground">
            Rules that act on tickets for you: when something happens, if the ticket matches, then do this. They run top to bottom.
          </p>
        </div>
        <Link
          href="/settings/workflows/new"
          className="press inline-flex h-11 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-[color-mix(in_oklch,var(--primary),var(--background)_12%)]"
        >
          <Plus aria-hidden className="size-4" />
          New rule
        </Link>
      </div>

      <p role="status" className="mb-2 min-h-5 text-[0.78rem] text-muted-foreground">
        {saving ? "Saving…" : status?.ok ? status.text : ""}
      </p>
      {status && !status.ok && <p className="mb-3 rounded-lg bg-destructive/10 px-3 py-2 text-[0.82rem] text-destructive">{status.text}</p>}

      {list.length === 0 ? (
        <div className="grid place-items-center rounded-xl border border-dashed bg-card px-6 py-14 text-center">
          <Workflow aria-hidden className="size-5 text-muted-foreground" />
          <p className="mt-2 text-sm font-medium">No rules yet</p>
          <p className="mt-1 max-w-sm text-[0.82rem] text-muted-foreground">
            Start with the busywork your team repeats, like routing VPN tickets to the network team or tagging VIP customers.
          </p>
        </div>
      ) : (
        <ol aria-label="Rules, in the order they run" className="divide-y rounded-xl border bg-card">
          {list.map((workflow, index) => (
            <li key={workflow.id} className={cn("flex items-center gap-2 px-2 py-2.5 sm:gap-3 sm:px-3", !workflow.enabled && "text-muted-foreground")}>
              <span className="hidden w-5 text-right font-mono text-[0.72rem] text-muted-foreground tabular-nums sm:block" aria-hidden>
                {index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <Link
                    href={`/settings/workflows/${workflow.id}`}
                    className={cn("truncate text-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:underline", workflow.enabled && "text-foreground")}
                  >
                    {workflow.name}
                  </Link>
                  <span className="text-[0.75rem] text-muted-foreground">{TRIGGER_LABELS[workflow.trigger]}</span>
                </p>
                <p className="mt-0.5 text-[0.78rem] text-muted-foreground">
                  {summary(workflow)}
                  {" · "}
                  <span className="tabular-nums">
                    {workflow.matchedCount === 0 ? "no matches yet" : `matched ${workflow.matchedCount} time${workflow.matchedCount === 1 ? "" : "s"}`}
                  </span>
                </p>
              </div>
              <div className="flex items-center">
                <button type="button" className={ICON_BUTTON} disabled={index === 0} onClick={() => move(index, index - 1)} aria-label={`Move "${workflow.name}" up`}>
                  <ArrowUp aria-hidden className="size-4" />
                </button>
                <button
                  type="button"
                  className={ICON_BUTTON}
                  disabled={index === list.length - 1}
                  onClick={() => move(index, index + 1)}
                  aria-label={`Move "${workflow.name}" down`}
                >
                  <ArrowDown aria-hidden className="size-4" />
                </button>
              </div>
              <label className="grid size-11 cursor-pointer place-items-center sm:size-auto sm:px-1">
                <Switch checked={workflow.enabled} onCheckedChange={(on) => toggle(workflow, on)} aria-label={`"${workflow.name}" is on`} />
              </label>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

const ICON_BUTTON =
  "press grid size-11 place-items-center rounded-lg text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-30 sm:size-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground";
