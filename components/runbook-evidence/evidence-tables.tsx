// The four lists of the evidence report. Plain tables, because an auditor
// reads them row by row and a printer keeps their columns; on a phone they
// scroll sideways rather than squeeze.

import type { EvidenceApprovalDto, EvidenceHistoryDto, EvidenceLinkUseDto, EvidenceTaskDto } from "@/lib/services/runbook-evidence";
import { cn } from "@/lib/utils";
import { actorText, calendarDate, OUTCOME_LABEL, stamp } from "./format";
import { ActorLines } from "./person";

const TH = "px-2 py-1.5 text-left text-[0.72rem] font-medium whitespace-nowrap text-muted-foreground first:pl-0 last:pr-0";
const TD = "px-2 py-2 align-top first:pl-0 last:pr-0";

function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table className="w-full min-w-[40rem] border-collapse text-[0.82rem] print:min-w-0 print:text-[0.75rem]">
        <thead className="border-b">
          <tr>
            {head.map((h) => (
              <th key={h} scope="col" className={TH}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">{children}</tbody>
      </table>
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="py-3 text-[0.82rem] text-muted-foreground">{children}</p>;
}

function TaskRef({ number, title }: { number: number; title: string }) {
  return (
    <span className="break-words">
      <span className="font-mono text-[0.72rem] text-muted-foreground">#{number}</span> {title}
    </span>
  );
}

const OUTCOME_STYLE: Record<EvidenceTaskDto["outcome"], string> = {
  open: "text-foreground",
  done: "text-success",
  approved: "text-success",
  rejected: "text-destructive",
  closed: "text-muted-foreground",
};

export function TasksTable({ tasks, timeZone, generatedAt }: { tasks: EvidenceTaskDto[]; timeZone: string; generatedAt: string }) {
  if (tasks.length === 0) return <Empty>No tasks yet: the runbook hasn&apos;t started.</Empty>;
  return (
    <Table head={["Task", "Owner", "Due", "Outcome", "Completed by", "Completed"]}>
      {tasks.map((t) => {
        // Overdue as of when the report was made, so a printed copy stays true to its date.
        const overdue = t.outcome === "open" && t.dueAt !== null && t.dueAt < generatedAt;
        return (
          <tr key={t.number}>
            <td className={TD}>
              <TaskRef number={t.number} title={t.title} />
              {(t.day1Blocking || t.isApproval) && (
                <span className="block text-[0.72rem] text-muted-foreground">{[t.isApproval && "Approval", t.day1Blocking && "Needed for day 1"].filter(Boolean).join(" · ")}</span>
              )}
            </td>
            <td className={cn(TD, "break-words text-muted-foreground")}>{t.owner}</td>
            <td className={cn(TD, "whitespace-nowrap tabular-nums")}>{t.dueAt ? stamp(t.dueAt, timeZone) : "No due date"}</td>
            <td className={cn(TD, "whitespace-nowrap font-medium", overdue ? "text-destructive" : OUTCOME_STYLE[t.outcome])}>
              {OUTCOME_LABEL[t.outcome]}
              {overdue && ", overdue"}
            </td>
            <td className={cn(TD, "break-words")}>{t.completedBy ? <ActorLines actor={t.completedBy} /> : <span className="text-muted-foreground">—</span>}</td>
            <td className={cn(TD, "whitespace-nowrap tabular-nums")}>{t.completedAt ? stamp(t.completedAt, timeZone) : <span className="text-muted-foreground">—</span>}</td>
          </tr>
        );
      })}
    </Table>
  );
}

export function ApprovalsTable({ approvals, timeZone }: { approvals: EvidenceApprovalDto[]; timeZone: string }) {
  if (approvals.length === 0) return <Empty>No approvals decided.</Empty>;
  return (
    <Table head={["Task", "Decision", "Decided by", "When", "Reason"]}>
      {approvals.map((a) => (
        <tr key={`${a.taskNumber}-${a.decidedAt}`}>
          <td className={TD}>
            <TaskRef number={a.taskNumber} title={a.title} />
          </td>
          <td className={cn(TD, "font-medium", a.decision === "approved" ? "text-success" : "text-destructive")}>{a.decision === "approved" ? "Approved" : "Rejected"}</td>
          <td className={cn(TD, "break-words")}><ActorLines actor={a.decidedBy} /></td>
          <td className={cn(TD, "whitespace-nowrap tabular-nums")}>{stamp(a.decidedAt, timeZone)}</td>
          {/* Typed by a person, possibly from an emailed link: plain text only. */}
          <td className={cn(TD, "break-words whitespace-pre-wrap")}>{a.reason ?? <span className="text-muted-foreground">—</span>}</td>
        </tr>
      ))}
    </Table>
  );
}

const LINK_ACTION = { done: "Marked done", approved: "Approved", rejected: "Rejected" } as const;

export function LinkUsesTable({ uses, timeZone }: { uses: EvidenceLinkUseDto[]; timeZone: string }) {
  if (uses.length === 0) return <Empty>No emailed task links were used.</Empty>;
  return (
    <Table head={["Task", "Used by", "Action", "When"]}>
      {uses.map((u) => (
        <tr key={`${u.taskNumber}-${u.usedAt}`}>
          <td className={TD}>
            <TaskRef number={u.taskNumber} title={u.title} />
          </td>
          <td className={cn(TD, "break-words")}><ActorLines actor={u.usedBy} /></td>
          <td className={TD}>{LINK_ACTION[u.action]}</td>
          <td className={cn(TD, "whitespace-nowrap tabular-nums")}>{stamp(u.usedAt, timeZone)}</td>
        </tr>
      ))}
    </Table>
  );
}

function historyText(h: EvidenceHistoryDto, timeZone: string): string {
  switch (h.type) {
    case "started":
      return "Started the runbook";
    case "completed":
      return "Every task done: runbook complete";
    case "cancelled":
      return h.detail.reason ? `Cancelled the runbook: ${h.detail.reason}` : "Cancelled the runbook";
    case "date_changed": {
      const dates = h.detail.from && h.detail.to ? `Moved the key date from ${calendarDate(h.detail.from)} to ${calendarDate(h.detail.to)}` : "Moved the key date";
      const cutoff = h.detail.cutoffTo && h.detail.cutoffTo !== h.detail.cutoffFrom ? `; access now ends ${stamp(h.detail.cutoffTo, timeZone)}` : "";
      return dates + cutoff;
    }
  }
}

export function HistoryList({ history, timeZone }: { history: EvidenceHistoryDto[]; timeZone: string }) {
  if (history.length === 0) return <Empty>Nothing recorded yet.</Empty>;
  return (
    <ol className="divide-y text-[0.82rem] print:text-[0.75rem]">
      {history.map((h) => (
        <li key={`${h.type}-${h.at}`} className="grid gap-x-4 gap-y-0.5 py-2 sm:grid-cols-[12.5rem_minmax(0,1fr)] print:grid-cols-[12.5rem_minmax(0,1fr)]">
          <span className="tabular-nums text-muted-foreground">{stamp(h.at, timeZone)}</span>
          <span className="break-words">
            <span className="font-medium">{actorText(h.by)}</span> · {historyText(h, timeZone)}
          </span>
        </li>
      ))}
    </ol>
  );
}
