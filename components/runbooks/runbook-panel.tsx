// The Runbook panel on a runbook ticket's page: who it's for, the key dates,
// the people involved, progress, and every task grouped by when it happens
// (before, on, or after the start date or last day). Each task links to its
// own ticket. Change date and Cancel live in RunbookActions (client).

import { CircleCheck, CircleDashed, CircleAlert, FileText, Lock, Hourglass } from "lucide-react";
import Link from "next/link";
import type { RunbookDto, RunbookTaskDto } from "@/lib/services/runbooks";
import { cn } from "@/lib/utils";
import { RunbookActions } from "./runbook-actions";

const KIND = {
  onboarding: { title: "Onboarding runbook", anchor: "Start date", phases: ["Before the start date", "Start date", "After the start date"] },
  offboarding: { title: "Offboarding runbook", anchor: "Last day", phases: ["Before the last day", "Last day", "After the last day"] },
} as const;

const STATE_LABEL: Record<RunbookDto["state"], string> = { requested: "Requested", active: "In progress", complete: "Complete", cancelled: "Cancelled" };
const STATE_STYLE: Record<RunbookDto["state"], string> = {
  requested: "bg-primary/10 text-link dark:bg-link/15",
  active: "bg-secondary text-foreground",
  complete: "bg-success-soft text-success",
  cancelled: "bg-muted text-muted-foreground",
};
const ROLE_LABEL = { hr: "HR", manager: "Manager", facilities: "Facilities", finance: "Finance" } as const;

/** "Mon 11 Jan 2027" for a calendar date (no time zone involved). */
export function longDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** "Mon 28 Dec, 17:00" in the helpdesk's zone. */
export function dueLabel(iso: string, timeZone?: string): string {
  return new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone });
}

function phaseOf(task: RunbookTaskDto): 0 | 1 | 2 {
  if (task.offsetDays === null) return 1;
  return task.offsetDays < 0 ? 0 : task.offsetDays === 0 ? 1 : 2;
}

function TaskState({ task }: { task: RunbookTaskDto }) {
  if (task.done) {
    return (
      <span className="inline-flex items-center gap-1 text-success">
        <CircleCheck aria-hidden className="size-3.5" />
        {task.status === "closed" ? "Closed" : "Done"}
      </span>
    );
  }
  if (task.overdue) {
    return (
      <span className="inline-flex items-center gap-1 text-destructive">
        <CircleAlert aria-hidden className="size-3.5" />
        Overdue
      </span>
    );
  }
  if (task.blocked) {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        <Hourglass aria-hidden className="size-3.5" />
        Waiting
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-foreground">
      <CircleDashed aria-hidden className="size-3.5" />
      To do
    </span>
  );
}

export function RunbookPanel({ runbook, timeZone, canChange }: { runbook: RunbookDto; timeZone?: string; canChange: boolean }) {
  const kind = KIND[runbook.kind];
  const { done, total, overdue } = runbook.progress;
  const percent = total ? Math.round((done / total) * 100) : 0;
  const groups = [0, 1, 2].map((phase) => runbook.tasks.filter((t) => phaseOf(t) === phase));
  const s = runbook.subject;
  const live = runbook.state === "active" || runbook.state === "requested";

  return (
    <section aria-labelledby="runbook-panel-title" className="mt-5 rounded-xl border bg-card">
      <div className="flex flex-col gap-3 border-b px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="runbook-panel-title" className="text-[0.95rem] font-medium">
            {kind.title}
          </h2>
          <span className={cn("inline-flex h-6 items-center rounded-md px-2 text-[0.75rem] font-medium", STATE_STYLE[runbook.state])}>{STATE_LABEL[runbook.state]}</span>
          {runbook.confidential && (
            <span className="inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[0.75rem] text-muted-foreground">
              <Lock aria-hidden className="size-3" />
              Confidential
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-start gap-2">
          {/* Who did each task and when, printable; once there are tasks to show. */}
          {runbook.state !== "requested" && (
            <Link
              href={`/runbooks/${runbook.ticketNumber}/evidence`}
              className="press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border bg-card px-3.5 text-[0.85rem] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary"
            >
              <FileText aria-hidden className="size-4 text-muted-foreground" />
              Evidence report
            </Link>
          )}
          {canChange && live && (
            <RunbookActions
              number={runbook.ticketNumber}
              kind={runbook.kind}
              state={runbook.state === "active" ? "active" : "requested"}
              anchorDate={runbook.anchorDate}
              cutoffAt={runbook.cutoffAt}
              timeZone={runbook.timezone ?? timeZone}
            />
          )}
        </div>
      </div>

      <dl className="grid gap-x-6 gap-y-3 px-4 py-3 text-[0.85rem] sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-[0.75rem] text-muted-foreground">Person</dt>
          <dd className="mt-0.5 font-medium break-words">{s.name}</dd>
          {(s.title || s.department) && <dd className="text-muted-foreground break-words">{[s.title, s.department].filter(Boolean).join(", ")}</dd>}
        </div>
        <div>
          <dt className="text-[0.75rem] text-muted-foreground">{kind.anchor}</dt>
          <dd className="mt-0.5 font-medium tabular-nums">{longDate(runbook.anchorDate)}</dd>
          {runbook.cutoffAt && <dd className="text-muted-foreground tabular-nums">Access ends {dueLabel(runbook.cutoffAt, runbook.timezone ?? timeZone)}</dd>}
        </div>
        <div>
          <dt className="text-[0.75rem] text-muted-foreground">Template</dt>
          <dd className="mt-0.5 break-words">{runbook.template ? runbook.template.name : "Not picked yet"}</dd>
          {runbook.template?.version && <dd className="text-muted-foreground">Version {runbook.template.version}</dd>}
        </div>
        <div>
          <dt className="text-[0.75rem] text-muted-foreground">People</dt>
          {runbook.stakeholders.length === 0 && <dd className="mt-0.5 text-muted-foreground">Nobody named</dd>}
          {runbook.stakeholders.map((p) => (
            <dd key={p.role} className="mt-0.5 break-words">
              <span className="text-muted-foreground">{ROLE_LABEL[p.role]}:</span> {p.name || p.email}
            </dd>
          ))}
        </div>
      </dl>

      {runbook.state === "requested" ? (
        <div className="flex flex-col gap-3 border-t px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[0.85rem] text-muted-foreground">
            {runbook.fromIntakeForm ? "Asked for through the HR intake form." : "Waiting to start."} Review the details, pick a template and start it.
          </p>
          {canChange && (
            <Link
              href={`/runbooks/new?from=${runbook.ticketNumber}`}
              className="press inline-flex h-11 shrink-0 items-center justify-center rounded-lg bg-primary px-3.5 text-[0.85rem] font-medium text-primary-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85"
            >
              Review and start
            </Link>
          )}
        </div>
      ) : (
        <>
          <div className="border-t px-4 py-3">
            <div className="flex items-baseline justify-between gap-3 text-[0.82rem]">
              <p>
                <span className="font-medium tabular-nums">
                  {done} of {total}
                </span>{" "}
                tasks done
              </p>
              {overdue > 0 && <p className="font-medium text-destructive tabular-nums">{overdue} overdue</p>}
            </div>
            <div
              role="progressbar"
              aria-label="Tasks done"
              aria-valuemin={0}
              aria-valuemax={total}
              aria-valuenow={done}
              aria-valuetext={`${done} of ${total} tasks done`}
              className="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary"
            >
              <div className={cn("h-full rounded-full", runbook.state === "complete" ? "bg-success" : "bg-primary")} style={{ width: `${percent}%` }} />
            </div>
          </div>

          {groups.map((tasks, phase) =>
            tasks.length === 0 ? null : (
              <div key={phase} className="border-t">
                <h3 className="px-4 pt-3 pb-1 text-[0.72rem] font-medium tracking-wide text-muted-foreground uppercase">{kind.phases[phase]}</h3>
                <ul aria-label={kind.phases[phase]} className="pb-2">
                  {tasks.map((task) => (
                    <li key={task.number}>
                      <Link
                        href={`/tickets/${task.number}`}
                        className="grid gap-x-4 gap-y-0.5 px-4 py-2 text-[0.85rem] outline-none focus-visible:bg-secondary sm:grid-cols-[minmax(0,1fr)_11rem_9.5rem_5.5rem] sm:items-center [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary/60"
                      >
                        <span className={cn("min-w-0 break-words", task.done && "text-muted-foreground")}>
                          <span className="font-mono text-[0.75rem] text-muted-foreground">#{task.number}</span> {task.title}
                          {task.day1Blocking && <span className="ml-1.5 text-[0.75rem] text-muted-foreground">· Needed for day 1</span>}
                          {task.isApproval && <span className="ml-1.5 text-[0.75rem] text-muted-foreground">· Approval</span>}
                        </span>
                        <span className="truncate text-muted-foreground">{task.owner.label}</span>
                        <span className={cn("tabular-nums text-muted-foreground", task.overdue && "text-destructive")}>{task.dueAt ? dueLabel(task.dueAt, timeZone) : "No due date"}</span>
                        <span className="text-[0.8rem] font-medium">
                          <TaskState task={task} />
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ),
          )}
        </>
      )}
    </section>
  );
}
