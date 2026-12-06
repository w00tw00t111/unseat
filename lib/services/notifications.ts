// Notification emails to agents.
//
// The assignee gets an email when a ticket is assigned to them and when the
// requester replies on their ticket (prod Section 9), and when someone adds
// them to a ticket. Nobody is ever emailed about a ticket they can't see
// (another team's): checked when queued and again just before sending.
// Each email's Message-ID
// holds a random 128-bit token stored in `notifications`. When the agent hits
// Reply in their mail client, that token comes back in In-Reply-To/References,
// which is how intake knows the reply is genuine (decision D26).
//
// Like replies, a notification is saved first with a `jobs` row, then sent;
// the sweep retries failures. `idempotency_key` makes sure the same event
// never produces two notifications (important for SLA escalations later).

import "server-only";
import { desc, eq } from "drizzle-orm";
import { getEmailAdapter } from "@/lib/adapters/email";
import { getDb, type Db } from "@/lib/db/client";
import { jobs, messages, notifications, tickets, users } from "@/lib/db/schema";
import type { NOTIFICATION_TYPES } from "@/lib/db/schema/enums";
import { notificationMessageId, notificationReplyAddress, tokenFromNotificationId } from "@/lib/email/message-id";
import { stripQuotedText } from "@/lib/email/quotes";
import { withSubjectToken } from "@/lib/email/threading";
import { NotFound } from "@/lib/errors";
import { getSupportSender, type DbOrTx } from "./messages";
import { userCanSeeTicket } from "./ticket-teams";

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NOTIFICATION_SEND_JOB = "notification.send";

/** The app's public URL, for the "Open ticket" link. */
function appUrl(): string {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, "");
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return "http://localhost:3000";
}

/** Why someone gets an SLA email, shown as one line under its intro. */
export type NotificationReason = { kind: "assignee" | "department_lead" | "admin"; department?: string };

/** The line that says why this person got the email, or null for none. Pure, for tests. */
export function reasonLine(reason: unknown): string | null {
  if (!reason || typeof reason !== "object" || !("kind" in reason)) return null;
  const { kind, department } = reason as NotificationReason;
  if (kind === "assignee") return "You're getting this as the ticket's assignee.";
  if (kind === "admin") return "You're getting this as an admin.";
  if (kind === "department_lead") {
    return department ? `You're getting this as a lead of the ${department} department.` : "You're getting this as a department lead.";
  }
  return null;
}

/**
 * Record a notification and queue its email. Call inside the transaction of
 * the change that caused it. Returns the job id, or null when this
 * notification already exists (same idempotency key) or the user isn't staff.
 */
export async function queueAgentNotification(
  tx: DbOrTx,
  input: {
    userId: string;
    ticketId: string;
    ticketNumber: number;
    type: NotificationType;
    idempotencyKey: string;
    /** Why they're told (SLA emails): kept with the notification, rendered as one line. The key doesn't include it. */
    reason?: NotificationReason;
  },
): Promise<string | null> {
  const [user] = await tx.select({ id: users.id, role: users.role }).from(users).where(eq(users.id, input.userId));
  if (!user || (user.role !== "agent" && user.role !== "admin")) return null;
  // Never email someone about a ticket they can't see (another team's ticket).
  const [ticket] = await tx
    .select({ id: tickets.id, teamId: tickets.teamId, assigneeId: tickets.assigneeId })
    .from(tickets)
    .where(eq(tickets.id, input.ticketId));
  if (!ticket || !(await userCanSeeTicket(tx, user, ticket))) return null;

  const sender = await getSupportSender(tx);
  const emailMessageId = notificationMessageId(input.ticketNumber, sender.domain);
  const [row] = await tx
    .insert(notifications)
    .values({
      userId: input.userId,
      ticketId: input.ticketId,
      type: input.type,
      emailMessageId,
      // Stored on its own (unique index) so intake finds a reply's
      // notification by equality instead of searching Message-IDs (D48).
      replyToken: tokenFromNotificationId(emailMessageId),
      idempotencyKey: input.idempotencyKey,
      ...(input.reason ? { meta: { reason: input.reason } } : {}),
    })
    .onConflictDoNothing({ target: notifications.idempotencyKey })
    .returning({ id: notifications.id });
  if (!row) return null;

  const [job] = await tx
    .insert(jobs)
    .values({
      type: NOTIFICATION_SEND_JOB,
      payload: { notificationId: row.id, ticketId: input.ticketId },
      idempotencyKey: `${NOTIFICATION_SEND_JOB}:${row.id}`,
    })
    .returning({ id: jobs.id });
  return job.id;
}

const INTRO: Record<NotificationType, string> = {
  assigned: "A ticket was assigned to you.",
  requester_replied: "The requester replied on your ticket.",
  sla_warning: "A ticket is close to breaching its SLA.",
  sla_breached: "A ticket has breached its SLA.",
  collaborator_added: "You were added to a ticket.",
};

/** Send one stored notification. Does nothing if it was already sent. */
export async function deliverNotification(notificationId: string, db: Db = getDb()): Promise<void> {
  const [row] = await db
    .select({
      notification: notifications,
      agentRole: users.role,
      agentEmail: users.email,
      agentName: users.name,
      agentCustom: users.custom,
      ticketNumber: tickets.number,
      subject: tickets.subject,
      summary: tickets.summary,
      teamId: tickets.teamId,
      assigneeId: tickets.assigneeId,
    })
    .from(notifications)
    .innerJoin(users, eq(users.id, notifications.userId))
    .innerJoin(tickets, eq(tickets.id, notifications.ticketId))
    .where(eq(notifications.id, notificationId));
  if (!row) throw new NotFound(`Notification ${notificationId} not found`);
  if (row.notification.sentAt) return;
  // Per-user opt-out (users.custom.notifyByEmail, default on). The row stays,
  // with sent_at null, so its token can still verify a reply if one arrives;
  // meta records why nothing was sent.
  // The ticket may have moved to another team since this was queued: if
  // they can't see it now, say nothing about it (the same "skipped" record).
  const canSee = await userCanSeeTicket(db, { id: row.notification.userId, role: row.agentRole }, {
    id: row.notification.ticketId,
    teamId: row.teamId,
    assigneeId: row.assigneeId,
  });
  const skipped = row.agentCustom?.notifyByEmail === false ? "opted_out" : !canSee ? "no_access" : null;
  if (skipped) {
    await db
      .update(notifications)
      .set({ meta: { ...(row.notification.meta as Record<string, unknown>), skipped } })
      .where(eq(notifications.id, notificationId));
    return;
  }

  const [latest] = await db
    .select({ bodyText: messages.bodyText, fromAddress: messages.fromAddress })
    .from(messages)
    .where(eq(messages.ticketId, row.notification.ticketId))
    .orderBy(desc(messages.createdAt))
    .limit(1);

  const sender = await getSupportSender(db);
  // Second carrier for the token (D48): replies are addressed to
  // help+n-<token>@..., so verification still works if a mail provider
  // rewrites our Message-ID.
  const token = row.notification.replyToken ?? tokenFromNotificationId(row.notification.emailMessageId);
  const replyTo = token
    ? { address: notificationReplyAddress(sender.address, token), name: sender.name }
    : { address: sender.address, name: sender.name };
  const why = reasonLine((row.notification.meta as Record<string, unknown> | null)?.reason);
  const lines = [
    INTRO[row.notification.type],
    ...(why ? [why] : []),
    "",
    `#${row.ticketNumber}: ${row.subject}`,
    `Open ticket: ${appUrl()}/tickets/${row.ticketNumber}`,
  ];
  if (row.summary) lines.push("", "Summary:", row.summary);
  if (latest) {
    lines.push("", `Latest message${latest.fromAddress ? ` from ${latest.fromAddress}` : ""}:`, stripQuotedText(latest.bodyText));
  }
  lines.push(
    "",
    "--",
    "Reply to this email to answer the requester. Your reply is sent from the support address.",
    "Replies can't change the ticket's status, fields or assignee.",
  );

  const sent = await getEmailAdapter().send({
    from: { address: sender.address, name: sender.name },
    to: [{ address: row.agentEmail, name: row.agentName }],
    replyTo,
    subject: withSubjectToken(row.subject, row.ticketNumber),
    text: lines.join("\n"),
    messageId: row.notification.emailMessageId,
    // Machine-written (RFC 3834), so an agent's out-of-office tool doesn't
    // answer it. The agent's own reply is a person's mail and still verifies
    // by its Reply-To token and In-Reply-To as before.
    autoSubmitted: "auto-generated",
  });
  await db
    .update(notifications)
    .set({ sentAt: new Date(), providerMessageId: sent.providerId })
    .where(eq(notifications.id, notificationId));
}
