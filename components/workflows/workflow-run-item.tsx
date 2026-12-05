// One "workflow ran" entry in a ticket's timeline: which rule matched and
// what it did. Quiet by default (one line, like other events); the list of
// actions opens on demand. Admins get a link to the rule.
//
// Renders a `workflow_ran` ticket event (written by lib/workflows/engine.ts):
// meta = { workflowId, name, trigger, depth, actions: [{ type, ok, detail?, error? }] }

import { GitBranch } from "lucide-react";
import Link from "next/link";
import { fullDate } from "@/components/tickets/format";
import { cn } from "@/lib/utils";
import { ACTION_LABELS, TRIGGER_LABELS, type WorkflowActionType, type WorkflowTrigger } from "@/lib/workflows/rule";

export type WorkflowRunEvent = {
  id: string;
  meta: Record<string, unknown>;
  createdAt: string;
};

type AppliedAction = { type: string; ok: boolean; detail?: string; error?: string };

function readMeta(meta: Record<string, unknown>) {
  const actions = Array.isArray(meta.actions) ? (meta.actions as AppliedAction[]) : [];
  return {
    workflowId: typeof meta.workflowId === "string" ? meta.workflowId : null,
    name: typeof meta.name === "string" ? meta.name : "A workflow",
    trigger: typeof meta.trigger === "string" ? (meta.trigger as WorkflowTrigger) : null,
    depth: typeof meta.depth === "number" ? meta.depth : 0,
    actions,
  };
}

export function WorkflowRunItem({ event, isAdmin, timeZone }: { event: WorkflowRunEvent; isAdmin: boolean; timeZone?: string }) {
  const { workflowId, name, trigger, depth, actions } = readMeta(event.meta);
  const failed = actions.filter((a) => !a.ok).length;
  const when = trigger && trigger !== "ticket.created" ? TRIGGER_LABELS[trigger]?.toLowerCase() : null;

  const title =
    isAdmin && workflowId ? (
      <Link href={`/settings/workflows/${workflowId}`} className="font-medium text-foreground underline-offset-4 hover:underline">
        {name}
      </Link>
    ) : (
      <span className="font-medium text-foreground">{name}</span>
    );

  return (
    <li className="py-1.5 pl-1 text-[0.8rem] text-muted-foreground">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-start gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <span className="mt-0.5 grid size-5 shrink-0 place-items-center">
            <GitBranch aria-hidden className="size-3.5" />
          </span>
          <p className="min-w-0 flex-1 leading-snug">
            Workflow {title} ran
            {when && <> when {when}</>}
            {depth > 0 && <> (after another rule&apos;s change)</>}
            {": "}
            <span className="tabular-nums">
              {actions.length} action{actions.length === 1 ? "" : "s"}
            </span>
            {failed > 0 && <span className="text-destructive">, {failed} failed</span>}
            <time dateTime={event.createdAt} className="ml-2 whitespace-nowrap text-[0.72rem]">
              {fullDate(event.createdAt, timeZone)}
            </time>
          </p>
        </summary>
        <ul className="mt-1.5 ml-[1.875rem] grid gap-1 border-l pl-3">
          {actions.map((action, index) => (
            <li key={index} className={cn("leading-snug", !action.ok && "text-destructive")}>
              <span className={cn(action.ok && "text-foreground")}>{ACTION_LABELS[action.type as WorkflowActionType] ?? action.type}</span>
              {action.ok ? action.detail && <span>: {action.detail}</span> : <span>: failed, {action.error}</span>}
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}
