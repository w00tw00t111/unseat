// The evidence report for one runbook (v1.2): a printable record of who did
// each step and when, for audits ("show me that access was removed by the
// cut-off") and for HR's own files.
//
// Everything after the header comes from ticket_events, never from the
// tickets' current fields: events are append-only (Rule 6), so the report
// shows what happened even if a ticket was edited later. Who may read it is
// the same as who may see the runbook ticket (runbooks.get checks the
// department and confidential rules in lib/auth/ticket-access.ts).

import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb } from "@/lib/db/client";
import type { TicketEventType } from "@/lib/events/write-ticket-event";
import { ticketEvents, tickets, users } from "@/lib/db/schema";
import { STAKEHOLDER_LABEL } from "./runbook-tasks";
import * as runbooks from "./runbooks";
import { parseInput } from "./shared";

export const EvidenceReportInput = z.object({ number: z.number().int().positive() });

/** Who did something, as the report prints it. */
export type EvidenceActorDto = {
  kind: "agent" | "stakeholder" | "system" | "workflow" | "ai" | "other";
  /** "Sam Desk", "Manager (Priya Shah)", "Unseat". */
  label: string;
  /** A stakeholder's email address: they have no account, so this is how they're identified. */
  email: string | null;
};

export type EvidenceTaskDto = {
  number: number;
  title: string;
  owner: string;
  dueAt: string | null;
  day1Blocking: boolean;
  isApproval: boolean;
  /** "closed" is a task closed without being done (the runbook was cancelled). */
  outcome: "open" | "done" | "approved" | "rejected" | "closed";
  completedAt: string | null;
  completedBy: EvidenceActorDto | null;
};

export type EvidenceApprovalDto = {
  taskNumber: number;
  title: string;
  decision: "approved" | "rejected";
  reason: string | null;
  decidedBy: EvidenceActorDto;
  decidedAt: string;
};

export type EvidenceLinkUseDto = {
  taskNumber: number;
  title: string;
  action: "done" | "approved" | "rejected";
  usedBy: EvidenceActorDto;
  usedAt: string;
};

export type EvidenceHistoryDto = {
  type: "started" | "date_changed" | "completed" | "cancelled";
  at: string;
  by: EvidenceActorDto;
  /** The date change (from, to) or the cancel reason. */
  detail: { from?: string; to?: string; cutoffFrom?: string | null; cutoffTo?: string | null; reason?: string | null };
};

export type EvidenceReportDto = {
  runbook: Pick<
    runbooks.RunbookDto,
    "ticketNumber" | "kind" | "state" | "confidential" | "subject" | "anchorDate" | "cutoffAt" | "template" | "stakeholders" | "startedAt" | "completedAt" | "progress"
  >;
  /** Every time in the report is shown in this zone: the runbook's own, else the helpdesk's. */
  timeZone: string;
  tasks: EvidenceTaskDto[];
  approvals: EvidenceApprovalDto[];
  linkUses: EvidenceLinkUseDto[];
  history: EvidenceHistoryDto[];
  generatedAt: string;
};

const EVENT_TYPES: TicketEventType[] = ["status_changed", "approval_decided", "task_link_used", "runbook_started", "runbook_anchor_changed", "runbook_completed", "runbook_cancelled"];
const DONE = new Set(["resolved", "closed"]);

type EventRow = { ticketId: string; type: string; actorType: string; actorName: string | null; actorEmail: string | null; newValue: unknown; oldValue: unknown; meta: Record<string, unknown>; createdAt: Date };
type Stakeholder = { role?: string; email?: string; name?: string };

/**
 * Turns an event's actor into words. Link actions run as the system with the
 * stakeholder recorded in the event's meta, so the stakeholder wins over
 * "system" when it is there.
 */
function describeActor(e: EventRow): EvidenceActorDto {
  const stakeholder = (e.meta.stakeholder ?? null) as Stakeholder | null;
  if (stakeholder?.email) {
    const role = STAKEHOLDER_LABEL[stakeholder.role ?? ""] ?? "Stakeholder";
    return { kind: "stakeholder", label: stakeholder.name ? `${role} (${stakeholder.name})` : role, email: stakeholder.email };
  }
  switch (e.actorType) {
    case "user":
      // A deleted user leaves the event behind; say so rather than drop it.
      return { kind: "agent", label: e.actorName ?? e.actorEmail ?? "A deleted user", email: null };
    case "system":
      return { kind: "system", label: "Unseat", email: null };
    case "workflow":
      return { kind: "workflow", label: "A workflow", email: null };
    case "ai":
      return { kind: "ai", label: "AI", email: null };
    default:
      return { kind: "other", label: e.actorType, email: null };
  }
}

const iso = (d: Date) => d.toISOString();
const text = (v: unknown) => (typeof v === "string" ? v : null);

/** The evidence report for a runbook ticket, by its number. */
export async function get(actor: Actor, input: z.input<typeof EvidenceReportInput>): Promise<EvidenceReportDto> {
  // Staff only: it reads like the ticket timeline, which requesters never see.
  assertCan(actor, "reports.read");
  const { number } = parseInput(EvidenceReportInput, input);
  // Also the access check: NotFound unless this actor may see the runbook ticket.
  const runbook = await runbooks.get(actor, { number });
  const db = getDb();

  // The runbook ticket and every task ticket, so events can be matched to them.
  const ticketRows = await db.select({ id: tickets.id, number: tickets.number }).from(tickets).where(eq(tickets.runbookId, runbook.id));
  const numberById = new Map(ticketRows.map((t) => [t.id, t.number]));
  const parentId = ticketRows.find((t) => t.number === runbook.ticketNumber)?.id;

  const actors = alias(users, "evidence_actors");
  const events: EventRow[] = ticketRows.length
    ? await db
        .select({
          ticketId: ticketEvents.ticketId,
          type: ticketEvents.type,
          actorType: ticketEvents.actorType,
          actorName: actors.name,
          actorEmail: actors.email,
          newValue: ticketEvents.newValue,
          oldValue: ticketEvents.oldValue,
          meta: ticketEvents.meta,
          createdAt: ticketEvents.createdAt,
        })
        .from(ticketEvents)
        .leftJoin(actors, sql`${ticketEvents.actorType} = 'user' and ${actors.id}::text = ${ticketEvents.actorId}`)
        .where(and(inArray(ticketEvents.ticketId, [...numberById.keys()]), inArray(ticketEvents.type, EVENT_TYPES)))
        .orderBy(asc(ticketEvents.createdAt))
    : [];

  const titleByNumber = new Map(runbook.tasks.map((t) => [t.number, t.title]));
  const taskOf = (e: EventRow) => {
    const n = numberById.get(e.ticketId);
    return n !== undefined && titleByNumber.has(n) ? { number: n, title: titleByNumber.get(n)! } : null;
  };

  // Events come oldest first, so the last write per task wins: a task
  // reopened and finished again shows its final completion.
  const completion = new Map<number, EventRow>();
  const decision = new Map<number, "approved" | "rejected">();
  const approvals: EvidenceApprovalDto[] = [];
  const linkUses: EvidenceLinkUseDto[] = [];
  const history: EvidenceHistoryDto[] = [];

  for (const e of events) {
    const task = taskOf(e);
    if (e.type === "status_changed" && task && DONE.has(String(e.newValue))) completion.set(task.number, e);
    else if (e.type === "approval_decided" && task) {
      const d = e.meta.decision === "rejected" ? "rejected" : "approved";
      decision.set(task.number, d);
      approvals.push({ taskNumber: task.number, title: task.title, decision: d, reason: text(e.meta.reason), decidedBy: describeActor(e), decidedAt: iso(e.createdAt) });
    } else if (e.type === "task_link_used" && task) {
      const action = e.meta.action === "approved" || e.meta.action === "rejected" ? e.meta.action : "done";
      linkUses.push({ taskNumber: task.number, title: task.title, action, usedBy: describeActor(e), usedAt: iso(e.createdAt) });
    } else if (e.ticketId === parentId) {
      // Runbook-level events. Cancelling also writes runbook_cancelled on each
      // task; only the runbook ticket's copy is listed.
      if (e.type === "runbook_started") history.push({ type: "started", at: iso(e.createdAt), by: describeActor(e), detail: {} });
      if (e.type === "runbook_completed") history.push({ type: "completed", at: iso(e.createdAt), by: describeActor(e), detail: {} });
      if (e.type === "runbook_cancelled") history.push({ type: "cancelled", at: iso(e.createdAt), by: describeActor(e), detail: { reason: text(e.meta.reason) } });
      if (e.type === "runbook_anchor_changed") {
        history.push({
          type: "date_changed",
          at: iso(e.createdAt),
          by: describeActor(e),
          detail: { from: text(e.oldValue) ?? undefined, to: text(e.newValue) ?? undefined, cutoffFrom: text(e.meta.cutoffFrom), cutoffTo: text(e.meta.cutoffTo) },
        });
      }
    }
  }

  const tasks: EvidenceTaskDto[] = runbook.tasks.map((t) => {
    const done = completion.get(t.number);
    // Only a task that is done now counts as completed; one reopened since stays open.
    const finished = t.done && done ? done : null;
    let outcome: EvidenceTaskDto["outcome"] = "open";
    if (t.done) outcome = decision.get(t.number) ?? (t.status === "closed" ? "closed" : "done");
    return {
      number: t.number,
      title: t.title,
      owner: t.owner.label,
      dueAt: t.dueAt,
      day1Blocking: t.day1Blocking,
      isApproval: t.isApproval,
      outcome,
      completedAt: finished ? iso(finished.createdAt) : null,
      completedBy: finished ? describeActor(finished) : null,
    };
  });

  return {
    runbook: {
      ticketNumber: runbook.ticketNumber,
      kind: runbook.kind,
      state: runbook.state,
      confidential: runbook.confidential,
      subject: runbook.subject,
      anchorDate: runbook.anchorDate,
      cutoffAt: runbook.cutoffAt,
      template: runbook.template,
      stakeholders: runbook.stakeholders,
      startedAt: runbook.startedAt,
      completedAt: runbook.completedAt,
      progress: runbook.progress,
    },
    timeZone: runbook.timezone ?? (await runbooks.calendarTimeZone(actor)),
    tasks,
    approvals,
    linkUses,
    history,
    generatedAt: new Date().toISOString(),
  };
}
