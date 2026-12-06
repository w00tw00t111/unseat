// The SLA sweep: warnings at 75 percent, breaches at 100 percent.
//
// Runs only from /api/internal/sweep (Rule 5). Ticket pages already show the
// exact state on read; the sweep is what records it (sla_warning,
// sla_breached), emails people and fires the sla.* workflow triggers.
//
// Safe to run twice, or twice at once: each ticket is locked while it's
// checked, and a warning or breach is written once per target and cycle (a
// reopened ticket starts a new resolution cycle). Notification emails are
// deduplicated by their idempotency key as well.

import "server-only";
import { and, asc, eq, inArray, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import { systemActor, userActor } from "@/lib/auth/actor";
import { canSeeTicket, loadCollaboratorIds, loadTicketAccess } from "@/lib/auth/ticket-access";
import { getDb } from "@/lib/db/client";
import { slaPolicies, teams, tickets, users } from "@/lib/db/schema";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { WARNING_SHARE, type SlaTargetKind } from "@/lib/sla/clock";
import { DEFAULT_ESCALATIONS, parsePolicy, raisedPriority, type Escalations, type Priority } from "@/lib/sla/policy";
import { runWorkflows, type WorkflowTrigger } from "@/lib/workflows/engine";
import { runTicketJobs } from "./intake";
import { queueAgentNotification, type NotificationReason } from "./notifications";
import type { Tx } from "./messages";
import { cycleKey, loadSlaHistory } from "./sla-engine";
import { teamLeadIds } from "./teams";

export type SweepSlaInput = { now?: Date; limit?: number };
export type SweepSlaResult = { checked: number; warned: number; breached: number; notified: number };

type Stage = "warning" | "breached";

/** Who gets an SLA email, and why (shown as one line in it). */
type Recipient = { userId: string; reason: NotificationReason };

type Outcome = {
  ticketId: string;
  number: number;
  triggers: WorkflowTrigger[];
  notified: number;
  warned: number;
  breached: number;
  /** Escalation actions to run after the commit, through the tickets service. */
  actions: { priority?: Priority; assigneeId?: string };
};

/**
 * Check every ticket whose warning point or due date has passed.
 *
 * Tickets due soonest come first; anything over `limit` waits for the next
 * sweep. Tickets already warned but not yet due are re-checked each time
 * (cheap: one locked read and an event lookup).
 */
export async function sweepSla({ now = new Date(), limit = 200 }: SweepSlaInput = {}): Promise<SweepSlaResult> {
  const db = getDb();
  const firstDue = and(isNull(tickets.firstResponseAt), lte(tickets.firstResponseWarnAt, now), eq(tickets.firstResponseBreached, false));
  const resolutionDue = and(lte(tickets.resolutionWarnAt, now), eq(tickets.resolutionBreached, false));
  const candidates = await db
    .select({ id: tickets.id })
    .from(tickets)
    // Runbook tickets and tasks are SLA-exempt (syncSla clears them); never warn about one.
    .where(and(notInArray(tickets.status, ["resolved", "closed"]), isNull(tickets.slaPausedAt), isNull(tickets.runbookId), or(firstDue, resolutionDue)))
    .orderBy(asc(sql`least(${tickets.firstResponseDueAt}, ${tickets.resolutionDueAt})`))
    .limit(limit);

  const result: SweepSlaResult = { checked: candidates.length, warned: 0, breached: 0, notified: 0 };
  for (const { id } of candidates) {
    const outcome = await db.transaction((tx) => sweepTicket(tx, id, now));
    if (!outcome) continue;
    result.warned += outcome.warned;
    result.breached += outcome.breached;
    result.notified += outcome.notified;
    await afterCommit(outcome);
  }
  return result;
}

async function sweepTicket(tx: Tx, ticketId: string, now: Date): Promise<Outcome | null> {
  // See lib/services/ticket-lock.ts for why not FOR UPDATE.
  const [ticket] = await tx.select().from(tickets).where(eq(tickets.id, ticketId)).for("no key update");
  if (!ticket || ticket.status === "resolved" || ticket.status === "closed" || ticket.slaPausedAt || ticket.runbookId) return null;

  const history = await loadSlaHistory(tx, ticket);
  const escalations = await escalationsFor(tx, ticket.slaPolicyId);
  const actor = systemActor();
  const outcome: Outcome = { ticketId, number: ticket.number, triggers: [], notified: 0, warned: 0, breached: 0, actions: {} };
  const patch: Partial<typeof tickets.$inferInsert> = {};

  const clocks: { target: SlaTargetKind; dueAt: Date | null; warnAt: Date | null; ticking: boolean; breached: boolean }[] = [
    {
      target: "first_response",
      dueAt: ticket.firstResponseDueAt,
      warnAt: ticket.firstResponseWarnAt,
      ticking: ticket.firstResponseAt === null,
      breached: ticket.firstResponseBreached,
    },
    {
      target: "resolution",
      dueAt: ticket.resolutionDueAt,
      warnAt: ticket.resolutionWarnAt,
      ticking: true,
      breached: ticket.resolutionBreached,
    },
  ];

  for (const clock of clocks) {
    if (!clock.ticking || !clock.dueAt || clock.breached) continue;
    const cycle = cycleKey(clock.target, history);
    if (history.has("sla_breached", clock.target, cycle)) continue;

    let stage: Stage | null = null;
    if (now >= clock.dueAt) stage = "breached";
    else if (clock.warnAt && now >= clock.warnAt && !history.has("sla_warning", clock.target, cycle)) stage = "warning";
    if (!stage) continue;

    const meta: Record<string, unknown> = {
      target: clock.target,
      cycle,
      dueAt: clock.dueAt.toISOString(),
      policyId: ticket.slaPolicyId,
      priority: ticket.priority,
    };

    if (stage === "breached") {
      patch[clock.target === "first_response" ? "firstResponseBreached" : "resolutionBreached"] = true;
      // Escalation actions run once per ticket, target and cycle: they're
      // recorded on this event, which is itself written only once.
      const actions: Outcome["actions"] = {};
      if (escalations.raisePriorityOnBreach && ticket.priority !== "urgent" && !outcome.actions.priority) {
        actions.priority = raisedPriority(ticket.priority as Priority);
      }
      if (escalations.reassignToOnBreach && escalations.reassignToOnBreach !== ticket.assigneeId && !outcome.actions.assigneeId) {
        actions.assigneeId = escalations.reassignToOnBreach;
      }
      Object.assign(outcome.actions, actions);
      meta.escalation = actions;
      outcome.breached += 1;
    } else {
      meta.share = WARNING_SHARE;
      outcome.warned += 1;
    }
    await writeTicketEvent(tx, actor, { ticketId, type: stage === "breached" ? "sla_breached" : "sla_warning", meta });

    const notify = stage === "breached" ? escalations.notifyOnBreach : escalations.notifyOnWarning;
    if (notify) {
      for (const { userId, reason } of await recipients(tx, stage, ticket)) {
        const job = await queueAgentNotification(tx, {
          userId,
          ticketId,
          ticketNumber: ticket.number,
          type: stage === "breached" ? "sla_breached" : "sla_warning",
          idempotencyKey: `sla:${ticketId}:${clock.target}:${stage}:${cycle}:${userId}`,
          // Shown as one line in the email ("as a lead of the Network department"); not part of the key.
          reason,
        });
        if (job) outcome.notified += 1;
      }
    }
    const trigger: WorkflowTrigger = stage === "breached" ? "sla.breached" : "sla.warning";
    if (!outcome.triggers.includes(trigger)) outcome.triggers.push(trigger);
  }

  // Keep updated_at: the breach shows on the timeline, not as an edit.
  if (Object.keys(patch).length > 0) await tx.update(tickets).set({ ...patch, updatedAt: ticket.updatedAt }).where(eq(tickets.id, ticketId));
  return outcome.triggers.length > 0 ? outcome : null;
}

/**
 * Who hears about a warning or breach. "Leads" are the leads of the ticket's
 * own department only: a parent department's leads aren't added (it rolls
 * up tickets, not escalations).
 * - Warning, assigned: the assignee.
 * - Warning, unassigned: the leads; every admin only when there are no leads
 *   (or the ticket has no department), so someone always hears.
 * - Breach: the assignee (if any), the leads and every admin.
 * Nobody is emailed about a ticket they couldn't open.
 */
async function recipients(tx: Tx, stage: Stage, ticket: { id: string; teamId: string | null; assigneeId: string | null; confidential: boolean }): Promise<Recipient[]> {
  const { assigneeId } = ticket;
  if (stage === "warning" && assigneeId) return [{ userId: assigneeId, reason: { kind: "assignee" } }];

  const staff = await tx
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(inArray(users.role, ["admin", "agent"]))
    .orderBy(asc(users.createdAt));
  const roleOf = new Map(staff.map((u) => [u.id, u.role]));
  const admins = staff.filter((u) => u.role === "admin").map((u) => u.id);
  // Only people who are still agents or admins.
  const leads = (ticket.teamId ? await teamLeadIds(ticket.teamId, tx) : []).filter((id) => roleOf.has(id));
  const [department] = ticket.teamId ? await tx.select({ name: teams.name }).from(teams).where(eq(teams.id, ticket.teamId)) : [];

  // In order of the closest reason: someone who is both the assignee and a lead hears once, as the assignee.
  const wanted: Recipient[] = [];
  const add = (userId: string, reason: NotificationReason) => {
    if (!wanted.some((r) => r.userId === userId)) wanted.push({ userId, reason });
  };
  if (stage === "breached" && assigneeId) add(assigneeId, { kind: "assignee" });
  for (const id of leads) add(id, { kind: "department_lead", department: department?.name ?? "" });
  if (stage === "breached" || leads.length === 0) for (const id of admins) add(id, { kind: "admin" });

  const collaboratorIds = await loadCollaboratorIds(ticket.id, tx);
  const visible: Recipient[] = [];
  for (const recipient of wanted) {
    const role = roleOf.get(recipient.userId);
    if (!role) continue;
    const access = await loadTicketAccess(userActor({ id: recipient.userId, role }), tx);
    if (canSeeTicket(access, { teamId: ticket.teamId, assigneeId, collaboratorIds, confidential: ticket.confidential })) visible.push(recipient);
  }
  return visible;
}

async function escalationsFor(tx: Tx, policyId: string | null): Promise<Escalations> {
  if (!policyId) return DEFAULT_ESCALATIONS;
  const [row] = await tx.select().from(slaPolicies).where(eq(slaPolicies.id, policyId));
  return row ? parsePolicy(row).escalations : DEFAULT_ESCALATIONS;
}

/**
 * After the breach is saved: escalation actions (through the tickets service,
 * so they're audited and recompute the SLA), then the sla.* workflows, then
 * the emails. A failure here never undoes the recorded warning or breach;
 * the emails stay queued and the next sweep's job run retries them.
 */
async function afterCommit(outcome: Outcome): Promise<void> {
  try {
    if (outcome.actions.priority || outcome.actions.assigneeId) {
      const ticketsService = await import("./tickets");
      await ticketsService.update(systemActor(), {
        number: outcome.number,
        ...(outcome.actions.priority ? { priority: outcome.actions.priority } : {}),
        ...(outcome.actions.assigneeId ? { assigneeId: outcome.actions.assigneeId } : {}),
      });
    }
  } catch (err) {
    console.error(`SLA escalation for ticket #${outcome.number} failed`, err);
  }
  for (const trigger of outcome.triggers) {
    try {
      await runWorkflows({ ticketId: outcome.ticketId, trigger, depth: 0 });
    } catch (err) {
      console.error(`Workflows for ${trigger} on ticket #${outcome.number} failed`, err);
    }
  }
  await runTicketJobs(outcome.ticketId).catch((err) => console.error(`Sending SLA emails for #${outcome.number} failed`, err));
}
