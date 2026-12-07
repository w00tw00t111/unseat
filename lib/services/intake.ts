// Email intake: turn one inbound email into a ticket or a reply.
//
// Both the Resend webhook and /api/dev/inbound call receiveEmail(), so local
// tests run exactly the code production runs. The steps follow the product
// spec (Section 7 "Request flow for a new email" and Section 9):
//
//   1. Drop mail that must never create a ticket: from our own address
//      (loops) or written by a machine (out-of-office, bounces, bulk).
//   2. Dedupe on Message-ID (providers retry webhooks).
//   3. Work out the ticket: reply headers, then the [#123] subject token,
//      then a new ticket.
//   4. Work out who wrote it: the requester, or an agent replying to a
//      notification (verified by the token in the notification's Message-ID).
//   5. Save files to blob storage, then save the message, attachments,
//      ticket_events and follow-up jobs in ONE transaction.
//
// The route answers 200 right after this. Follow-up work (acknowledgement
// email, agent notifications, workflows, AI) runs from `jobs` rows, first in
// the same request via after(), and again from the sweep if anything failed.

import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getBlobStore } from "@/lib/adapters/blob";
import type { InboundEmail } from "@/lib/adapters/email/types";
import { runAiPipeline } from "@/lib/ai/pipeline";
import { AI_STEP_JOB } from "@/lib/ai/step-job";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb, type Db } from "@/lib/db/client";
import { attachments, jobs, messages, notifications, ticketRecipients, tickets, users } from "@/lib/db/schema";
import { checkAgentReply, type AgentReplyCheck } from "@/lib/email/agent-reply";
import { detectAutoReply } from "@/lib/email/auto-reply";
import { normalizeAddress, normalizeMessageId } from "@/lib/email/headers";
import { replyMessageId, tokensFromAddresses } from "@/lib/email/message-id";
import { stripQuotedText } from "@/lib/email/quotes";
import { htmlToText, referencedContentIds, sanitizeEmailHtml } from "@/lib/email/sanitize";
import { decideThread, replyIdsInOrder } from "@/lib/email/threading";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { RUNBOOK_EVENT_JOB, TASK_LINK_JOB } from "@/lib/runbooks/jobs";
import { runWorkflowJob, runWorkflows, WORKFLOW_RUN_JOB } from "@/lib/workflows/engine";
import { deliverOutboundMessage, EMAIL_SEND_JOB, getSupportSender, isOwnAddress, type DbOrTx, type Tx } from "./messages";
import { deliverNotification, NOTIFICATION_SEND_JOB, queueAgentNotification } from "./notifications";
import { defaultTeamId, userCanSeeTicket } from "./ticket-teams";
import { parseInput } from "./shared";
import { syncSla } from "./sla-engine";
import { lockTicketForUpdate } from "./ticket-lock";
import type { ATTACHMENT_COPY_JOB } from "./attachment-copy";
import type { TICKET_COPY_FOLLOWUP_JOB } from "./ticket-copy";

// ---------------------------------------------------------------------------
// Input and result
// ---------------------------------------------------------------------------

const Address = z.object({ address: z.string(), name: z.string().optional() });

/** The parsed email, as produced by an EmailAdapter. Validated at the service boundary. */
export const ReceiveEmailInput = z.object({
  messageId: z.string(),
  inReplyTo: z.string().nullable(),
  references: z.array(z.string()),
  from: Address,
  to: z.array(Address),
  cc: z.array(Address),
  subject: z.string(),
  text: z.string(),
  html: z.string().nullable(),
  headers: z.record(z.string(), z.string()),
  auth: z.object({
    spf: z.enum(["pass", "fail", "none"]).optional(),
    dkim: z.enum(["pass", "fail", "none"]).optional(),
    dmarc: z.enum(["pass", "fail", "none"]).optional(),
  }),
  attachments: z.array(
    z.object({
      filename: z.string(),
      contentType: z.string(),
      size: z.number(),
      content: z.instanceof(Buffer),
      contentId: z.string().nullable().default(null),
      disposition: z.enum(["inline", "attachment"]).nullable().default(null),
    }),
  ),
  raw: z.instanceof(Buffer).nullable(),
});

export type IntakeResult =
  | { status: "dropped"; reason: string }
  | { status: "duplicate" }
  | {
      status: "stored";
      ticketId: string;
      ticketNumber: number;
      messageId: string;
      createdTicket: boolean;
      /** "verified" = sent on to the requester; "unverified" = stored, nothing sent. */
      agentReply: "verified" | "unverified" | null;
      /** Follow-up jobs to run after the response (see runTicketJobs). */
      jobIds: string[];
    };

/** Postgres "unique_violation". */
const UNIQUE_VIOLATION = "23505";

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === UNIQUE_VIOLATION || e?.cause?.code === UNIQUE_VIOLATION;
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

/**
 * Ticket id for the first of these Message-IDs (in list order) that we stored
 * as a message or sent as a notification. The caller orders the list
 * In-Reply-To first, then References newest first (replyIdsInOrder): after a
 * split, one thread's ids can live on two tickets, and the newest must win.
 */
async function findTicketByMessageIds(db: Db, ids: string[]): Promise<string | null> {
  if (ids.length === 0) return null;
  const found = new Map<string, string>();
  const stored = await db
    .select({ id: messages.emailMessageId, ticketId: messages.ticketId })
    .from(messages)
    .where(inArray(messages.emailMessageId, ids));
  for (const row of stored) if (row.id) found.set(row.id, row.ticketId);
  const sent = await db
    .select({ id: notifications.emailMessageId, ticketId: notifications.ticketId })
    .from(notifications)
    .where(inArray(notifications.emailMessageId, ids));
  for (const row of sent) if (!found.has(row.id)) found.set(row.id, row.ticketId);
  for (const id of ids) {
    const ticketId = found.get(id);
    if (ticketId) return ticketId;
  }
  return null;
}

/**
 * Follows the merge pointer. A merged ticket is closed and points at the
 * ticket that now holds its conversation, so mail that finds it by header,
 * subject token or notification token lands there instead. Merges flatten
 * chains (the pointer never leads to another merged ticket); the loop only
 * guards against bad data.
 */
export async function resolveMerged(db: DbOrTx, ticketId: string): Promise<{ ticketId: string; mergedFromNumber: number | null }> {
  let current = ticketId;
  let mergedFromNumber: number | null = null;
  for (let hop = 0; hop < 5; hop++) {
    const [row] = await db.select({ number: tickets.number, mergedIntoId: tickets.mergedIntoId }).from(tickets).where(eq(tickets.id, current));
    if (!row?.mergedIntoId) break;
    mergedFromNumber ??= row.number;
    current = row.mergedIntoId;
  }
  return { ticketId: current, mergedFromNumber };
}

/** Every address on one ticket's conversation: requester, message senders and To/Cc, extra recipients. */
async function participantsOf(db: Db, ticketId: string): Promise<string[]> {
  const [ticket] = await db
    .select({ requesterEmail: users.email })
    .from(tickets)
    .innerJoin(users, eq(users.id, tickets.requesterId))
    .where(eq(tickets.id, ticketId));
  if (!ticket) return [];
  const rows = await db
    .select({ from: messages.fromAddress, to: messages.to, cc: messages.cc })
    .from(messages)
    .where(eq(messages.ticketId, ticketId));
  const extra = await db
    .select({ address: ticketRecipients.address })
    .from(ticketRecipients)
    .where(and(eq(ticketRecipients.ticketId, ticketId), isNull(ticketRecipients.removedAt)));
  const participants = new Set([ticket.requesterEmail, ...extra.map((r) => r.address)]);
  for (const row of rows) {
    if (row.from) participants.add(row.from);
    for (const person of [...row.to, ...row.cc]) participants.add(person.address);
  }
  return [...participants];
}

/**
 * The ticket with this number, and every address already on its
 * conversation. For a merged ticket, the people on the ticket it was merged
 * into count too: its messages moved there, but its requester did not.
 */
async function findTicketByNumber(db: Db, number: number) {
  const [ticket] = await db.select({ ticketId: tickets.id }).from(tickets).where(eq(tickets.number, number));
  if (!ticket) return null;
  const participants = new Set(await participantsOf(db, ticket.ticketId));
  const resolved = await resolveMerged(db, ticket.ticketId);
  if (resolved.ticketId !== ticket.ticketId) for (const a of await participantsOf(db, resolved.ticketId)) participants.add(a);
  return { ticketId: ticket.ticketId, participants: [...participants] };
}

/** Notifications carrying one of these reply tokens (unique index, equality lookup). */
async function findNotificationsByTokens(db: Db, tokens: string[]) {
  if (tokens.length === 0) return [];
  return db
    .select({ userId: notifications.userId, ticketId: notifications.ticketId, emailMessageId: notifications.emailMessageId })
    .from(notifications)
    .where(inArray(notifications.replyToken, tokens));
}

/** Has this email been stored (or, for agent replies, forwarded) already? */
async function isDuplicate(db: Db, messageId: string): Promise<boolean> {
  const [stored] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(eq(messages.emailMessageId, messageId))
    .limit(1);
  if (stored) return true;
  const [forwarded] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(eq(jobs.idempotencyKey, agentReplyKey(messageId)))
    .limit(1);
  return Boolean(forwarded);
}

/** Emailed agent replies are stored under the Message-ID we send them with, so the inbound id lives in this job key. */
function agentReplyKey(inboundMessageId: string): string {
  return `${EMAIL_SEND_JOB}:agent-reply:${inboundMessageId}`;
}

/** A stable id for the rare email that arrives without a Message-ID, so retries still dedupe. */
function fallbackMessageId(email: InboundEmail): string {
  const hash = createHash("sha256");
  if (email.raw) hash.update(email.raw);
  else hash.update([email.from.address, email.subject, email.text, email.headers["date"] ?? ""].join("\n"));
  return `<missing-${hash.digest("hex").slice(0, 32)}@unseat.invalid>`;
}

/** Find the sender's user row, creating a requester (no password, can't sign in) if new. */
async function findOrCreateRequester(tx: Tx, from: { address: string; name?: string }) {
  const email = normalizeAddress(from.address);
  const name = from.name?.trim() || email.split("@")[0];
  await tx.insert(users).values({ email, name, role: "requester" }).onConflictDoNothing({ target: users.email });
  const [user] = await tx.select({ id: users.id, role: users.role }).from(users).where(eq(users.email, email));
  return user;
}

// ---------------------------------------------------------------------------
// Blob storage (outside the transaction: uploads can be slow)
// ---------------------------------------------------------------------------

type StoredFile = { id: string; filename: string; contentType: string; size: number; blobKey: string; contentId: string | null };

type StoredFiles = {
  rawBlobKey: string | null;
  attachments: StoredFile[];
  skipped: number;
};

/** Keep only safe characters in a stored file name. */
function safeName(filename: string): string {
  return filename.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "").slice(0, 100) || "file";
}

async function storeFiles(email: InboundEmail, messageDbId: string): Promise<StoredFiles> {
  const store = getBlobStore();
  // No blob store configured (Rule 11): keep going without files. The status
  // page already shows that storage is missing.
  if (!store) return { rawBlobKey: null, attachments: [], skipped: email.attachments.length };

  const prefix = `messages/${messageDbId}`;
  const result: StoredFiles = { rawBlobKey: null, attachments: [], skipped: 0 };
  try {
    if (email.raw) {
      await store.put(`${prefix}/raw.eml`, email.raw, "message/rfc822");
      result.rawBlobKey = `${prefix}/raw.eml`;
    }
    for (const [index, file] of email.attachments.entries()) {
      const blobKey = `${prefix}/${index + 1}-${safeName(file.filename)}`;
      await store.put(blobKey, file.content, file.contentType);
      // The id is chosen now so the HTML can point at the file before the row exists.
      result.attachments.push({
        id: randomUUID(),
        filename: file.filename,
        contentType: file.contentType,
        size: file.size,
        blobKey,
        contentId: file.contentId,
      });
    }
  } catch (err) {
    // A storage outage must not lose the email itself. Store what we have.
    console.error("intake: blob upload failed", err);
    result.skipped = email.attachments.length - result.attachments.length;
  }
  return result;
}

// ---------------------------------------------------------------------------
// receiveEmail
// ---------------------------------------------------------------------------

export async function receiveEmail(actor: Actor, input: InboundEmail): Promise<IntakeResult> {
  assertCan(actor, "ticket.create");
  const email = parseInput(ReceiveEmailInput, input) as InboundEmail;
  const db = getDb();

  const fromAddress = normalizeAddress(email.from.address);
  if (!fromAddress) return { status: "dropped", reason: "No sender address" };

  // 1. Loop protection.
  const support = await getSupportSender(db);
  if (isOwnAddress(support, fromAddress)) return { status: "dropped", reason: "Sent from our own support address" };
  const autoReason = detectAutoReply({ headers: email.headers, subject: email.subject, fromAddress });
  if (autoReason) return { status: "dropped", reason: autoReason };

  // 2. Dedupe.
  const inboundId = normalizeMessageId(email.messageId) ?? fallbackMessageId(email);
  if (await isDuplicate(db, inboundId)) return { status: "duplicate" };

  const [knownSender] = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(eq(users.email, fromAddress));
  const isStaff = knownSender?.role === "agent" || knownSender?.role === "admin";

  // In-Reply-To first, then References newest first (see findTicketByMessageIds).
  const replyToIds = replyIdsInOrder(email.inReplyTo, email.references);
  // Notification tokens in "help+n-<token>@..." To/Cc addresses (D48). Only
  // looked up for staff: a requester writing to such an address is just a
  // requester, threaded the normal way.
  const addressTokens = tokensFromAddresses([...email.to, ...email.cc].map((a) => a.address), support.domains);
  const tokenNotifications = isStaff ? await findNotificationsByTokens(db, addressTokens) : [];

  // Steps 3 and 4 decide where the email goes. They run before the
  // transaction (lookups only), and run again if the ticket was merged or
  // closed while the files uploaded (see TicketMovedDuringIntake).
  const decide = async () => {
    // 3. Thread.
    const thread = await decideThread(
      { replyToIds: [...replyToIds, ...tokenNotifications.map((n) => n.emailMessageId)], subject: email.subject, fromAddress },
      {
        findTicketByMessageIds: (ids) => findTicketByMessageIds(db, ids),
        resolveMerged: (ticketId) => resolveMerged(db, ticketId),
        // Staff count as participants on every ticket, so an agent's email with
        // only "[#123]" lands on that ticket (stored unverified, step 4) instead
        // of opening a new ticket with the agent as requester.
        findTicketByNumber: async (n) => {
          const found = await findTicketByNumber(db, n);
          if (found && isStaff) found.participants.push(fromAddress);
          return found;
        },
      },
    );
    let existing = thread.kind === "existing" ? await loadTicket(db, thread.ticketId) : null;
    // Mail that found a merged ticket was moved on to its primary; the timeline says so.
    const redirectedFrom: number | null = thread.kind === "existing" ? thread.redirectedFrom : null;
    // A reply to a closed ticket starts a new one that points back to it. This
    // runs after the merge pointer was followed, so it checks the primary: a
    // merged ticket is closed too, but its replies belong on the primary.
    const previousTicketNumber = existing?.status === "closed" ? existing.number : null;
    if (existing?.status === "closed") existing = null;

    // 4. Who wrote it? (Looked up before threading; see below.)
    let agentCheck: AgentReplyCheck | null = null;
    if (existing && isStaff && existing.requesterId !== knownSender.id) {
      const matched = replyToIds.length
        ? await db
            .select({
              userId: notifications.userId,
              ticketId: notifications.ticketId,
              emailMessageId: notifications.emailMessageId,
            })
            .from(notifications)
            .where(inArray(notifications.emailMessageId, replyToIds))
        : [];
      // A notification about a ticket that was later merged vouches for the
      // primary: that is where the agent's answer now belongs.
      const vouching = await Promise.all(
        [...matched, ...tokenNotifications].map(async (n) => ({ ...n, ticketId: (await resolveMerged(db, n.ticketId)).ticketId })),
      );
      agentCheck = checkAgentReply({
        sender: knownSender,
        ticketId: existing.id,
        replyToIds,
        addressTokens,
        notifications: vouching,
        auth: email.auth,
      });
      // An agent who can no longer see the ticket (it moved to another team)
      // can't answer it by email either: stored unverified, nothing is sent.
      if (agentCheck.verified && !(await userCanSeeTicket(db, knownSender, existing))) {
        agentCheck = { verified: false, reason: "Sender can't see this ticket" };
      }
    }
    return { existing, redirectedFrom, previousTicketNumber, agentCheck };
  };
  let { existing, redirectedFrom, previousTicketNumber, agentCheck } = await decide();

  // 5. Files first (slow, outside the transaction), then everything else at once.
  const messageDbId = randomUUID();
  const files = await storeFiles(email, messageDbId);
  const bodyText = email.text.trim() ? email.text : email.html ? htmlToText(email.html) : "";
  // Pictures carried inside the email (cid:) point at their stored file. A
  // file the HTML shows is "inline"; any other file is an ordinary attachment.
  const cidMap = new Map(files.attachments.flatMap((f) => (f.contentId ? [[f.contentId, f.id] as const] : [])));
  const shownIds = referencedContentIds(email.html);
  const bodyHtml = sanitizeEmailHtml(email.html, { cidMap });

  await intakeTestHooks.beforeAppend?.();
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const jobIds: string[] = [];

        // The ticket.
        let ticketId: string;
        let ticketNumber: number;
        let createdTicket = false;
        let requesterId: string;
        if (existing) {
          // Lock the ticket before inserting anything for it, so a workflow or
          // agent working on it at the same moment queues instead of
          // deadlocking (lib/services/ticket-lock.ts).
          await lockTicketForUpdate(tx, { id: existing.id });
          // The decision was made before the lock: if a merge (or a close)
          // landed in between, decide again with fresh data rather than
          // append to a ticket that no longer takes replies.
          const [now] = await tx.select({ status: tickets.status, mergedIntoId: tickets.mergedIntoId }).from(tickets).where(eq(tickets.id, existing.id));
          if (!now || now.mergedIntoId !== null || now.status === "closed") throw new TicketMovedDuringIntake();
          ticketId = existing.id;
          ticketNumber = existing.number;
          requesterId = existing.requesterId;
        } else {
          const requester = await findOrCreateRequester(tx, email.from);
          requesterId = requester.id;
          const [ticket] = await tx
            .insert(tickets)
            // Every new email lands in the default team; workflows and the AI may route it after.
            .values({ subject: (email.subject || "(no subject)").slice(0, 500), requesterId, channel: "email", teamId: await defaultTeamId(tx) })
            .returning({ id: tickets.id, number: tickets.number });
          ticketId = ticket.id;
          ticketNumber = ticket.number;
          createdTicket = true;
          await writeTicketEvent(tx, actor, {
            ticketId,
            type: "created",
            meta: { via: "email", ...(previousTicketNumber ? { previousTicketNumber } : {}) },
          });
        }

        const common = {
          id: messageDbId,
          ticketId,
          channel: "email" as const,
          fromAddress,
          to: email.to,
          cc: email.cc,
          bodyHtmlSanitized: bodyHtml,
          inReplyTo: email.inReplyTo,
          rawBlobKey: files.rawBlobKey,
        };
        // Rule 6: the timeline entry lists the files that came with the message,
        // and the merged ticket the email was addressed to, if any.
        const fileMeta = {
          ...(files.attachments.length ? { attachments: files.attachments.map((f) => ({ id: f.id, filename: f.filename })) } : {}),
          ...(files.skipped ? { attachmentsSkipped: files.skipped } : {}),
          // "Arrived on #102, merged here."
          ...(existing && redirectedFrom !== null ? { redirectedFrom } : {}),
        };
        let agentReply: "verified" | "unverified" | null = null;

        // A runbook task never emails anyone and its conversation is internal
        // notes only: mail that lands on one (an agent answering a task
        // notification, someone writing with its [#123]) is kept as a note,
        // changes nothing and sends nothing.
        const onTask = existing !== null && existing.runbookId !== null && existing.taskKey !== null;

        if (onTask) {
          const fromAgent = agentCheck?.verified === true;
          await tx.insert(messages).values({
            ...common,
            direction: "in",
            visibility: "internal",
            authorType: agentCheck ? "agent" : "requester",
            authorId: agentCheck ? knownSender.id : (await findOrCreateRequester(tx, email.from)).id,
            bodyText: fromAgent ? stripQuotedText(bodyText) : bodyText,
            emailMessageId: inboundId,
          });
          await writeTicketEvent(tx, actor, {
            ticketId,
            type: "message_added",
            meta: {
              via: "email",
              messageId: messageDbId,
              direction: "in",
              visibility: "internal",
              authorType: agentCheck ? "agent" : "requester",
              runbookTask: true,
              ...(agentCheck && !agentCheck.verified ? { unverifiedAgentEmail: true, reason: agentCheck.reason } : {}),
              ...fileMeta,
            },
          });
        } else if (agentCheck?.verified) {
          // A genuine agent reply: becomes a public reply sent from the support
          // address. Only the new text is kept for sending, not the quoted thread.
          agentReply = "verified";
          await tx.insert(messages).values({
            ...common,
            // Text only: the agent's HTML quotes our notification email
            // (summary, latest message), which must never reach the requester.
            // Their files are kept as ordinary attachments.
            bodyHtmlSanitized: null,
            direction: "out",
            visibility: "public",
            authorType: "agent",
            authorId: knownSender.id,
            bodyText: stripQuotedText(bodyText),
            // The email we send gets our own Message-ID, so the requester's next
            // reply threads back by header. The agent's original id is kept in
            // the job key below for dedupe.
            emailMessageId: replyMessageId(ticketNumber, support.domain),
          });
          // A plain insert (not "on conflict do nothing"): if the same email
          // races in twice, the unique key fails and the whole transaction rolls back.
          const [job] = await tx
            .insert(jobs)
            .values({
              type: EMAIL_SEND_JOB,
              payload: { messageId: messageDbId, ticketId },
              idempotencyKey: agentReplyKey(inboundId),
            })
            .returning({ id: jobs.id });
          jobIds.push(job.id);
          await tx
            .update(tickets)
            .set({ firstResponseAt: sql`coalesce(${tickets.firstResponseAt}, now())` })
            .where(eq(tickets.id, ticketId));
          await writeTicketEvent(tx, actor, {
            ticketId,
            type: "message_added",
            meta: { via: "email", messageId: messageDbId, direction: "out", visibility: "public", authorType: "agent", authorId: knownSender.id, ...fileMeta },
          });
        } else if (agentCheck) {
          // Looked like an agent but failed the check: keep it for the record,
          // internal only, and send nothing (prod Section 9).
          agentReply = "unverified";
          await tx.insert(messages).values({
            ...common,
            direction: "in",
            visibility: "internal",
            authorType: "agent",
            authorId: knownSender.id,
            bodyText,
            emailMessageId: inboundId,
          });
          await writeTicketEvent(tx, actor, {
            ticketId,
            type: "message_added",
            meta: {
              via: "email",
              messageId: messageDbId,
              direction: "in",
              visibility: "internal",
              authorType: "agent",
              unverifiedAgentEmail: true,
              reason: agentCheck.reason,
              ...fileMeta,
            },
          });
        } else {
          // The requester (or someone they CC'd).
          const author = existing ? await findOrCreateRequester(tx, email.from) : { id: requesterId };
          await tx.insert(messages).values({
            ...common,
            direction: "in",
            visibility: "public",
            authorType: "requester",
            authorId: author.id,
            bodyText,
            emailMessageId: inboundId,
          });
          await writeTicketEvent(tx, actor, {
            ticketId,
            type: "message_added",
            meta: { via: "email", messageId: messageDbId, direction: "in", visibility: "public", authorType: "requester", ...fileMeta },
          });

          if (existing) {
            await reopenOnReply(tx, actor, existing);
            // Tell the assignee their requester replied.
            if (existing.assigneeId) {
              const job = await queueAgentNotification(tx, {
                userId: existing.assigneeId,
                ticketId,
                ticketNumber,
                type: "requester_replied",
                idempotencyKey: `requester_replied:${messageDbId}`,
              });
              if (job) jobIds.push(job);
            }
          }
          // A new ticket's "we got your message" email is the built-in
          // "Acknowledge new requests" workflow (migration 0010), so admins can
          // reword it or turn it off like any other rule.
        }

        if (files.attachments.length > 0) {
          // Inline only where the HTML still shows it; a verified agent reply keeps no HTML.
          const keepsHtml = agentCheck?.verified !== true;
          await tx.insert(attachments).values(
            files.attachments.map((file) => ({
              ...file,
              messageId: messageDbId,
              ticketId,
              inline: keepsHtml && file.contentId !== null && shownIds.has(file.contentId),
            })),
          );
        }

        // Workflows and AI run for what the requester wrote, not for agent mail
        // (nor for notes on a runbook task).
        if (!agentCheck && !onTask) {
          const trigger = createdTicket ? "ticket.created" : "reply.received";
          const [job] = await tx
            .insert(jobs)
            .values({
              type: TICKET_PROCESS_JOB,
              payload: { ticketId, messageId: messageDbId, trigger },
              idempotencyKey: `${TICKET_PROCESS_JOB}:${messageDbId}`,
            })
            .returning({ id: jobs.id });
          jobIds.push(job.id);
        }

        // New ticket: due dates. Requester reply: resume or reopen. Verified
        // agent reply: first response met. All in this transaction.
        await syncSla(tx, actor, ticketId);

        return { status: "stored", ticketId, ticketNumber, messageId: messageDbId, createdTicket, agentReply, jobIds } as const;
      });
    } catch (err) {
      // The ticket was merged or closed after the decision: decide again
      // (the files stay stored under the same message id). Twice at most.
      if (err instanceof TicketMovedDuringIntake && attempt < 2) {
        ({ existing, redirectedFrom, previousTicketNumber, agentCheck } = await decide());
        continue;
      }
      // Two copies of the same email raced past the first check; the unique
      // Message-ID (or job key) stopped the second one and rolled it back.
      if (isUniqueViolation(err)) return { status: "duplicate" };
      throw err;
    }
  }
}

/** Thrown inside the intake transaction when its ticket was merged or closed after threading decided. */
class TicketMovedDuringIntake extends Error {
  constructor() {
    super("The ticket was merged or closed while this email was being stored");
  }
}

/**
 * Test seam: runs between the threading decision and the transaction, so a
 * DB test can merge the ticket in that gap. Never set outside tests.
 */
export const intakeTestHooks: { beforeAppend?: () => Promise<void> } = {};

async function loadTicket(db: Db, ticketId: string) {
  const [ticket] = await db
    .select({
      id: tickets.id,
      number: tickets.number,
      status: tickets.status,
      requesterId: tickets.requesterId,
      assigneeId: tickets.assigneeId,
      teamId: tickets.teamId,
      runbookId: tickets.runbookId,
      taskKey: tickets.taskKey,
    })
    .from(tickets)
    .where(eq(tickets.id, ticketId));
  return ticket ?? null;
}

/**
 * A requester reply wakes up a ticket that was waiting on them (pending) or
 * that was resolved: it goes back to "open". Closed tickets never get here
 * (a reply to those starts a new ticket).
 */
async function reopenOnReply(
  tx: Tx,
  actor: Actor,
  ticket: { id: string; status: string },
): Promise<void> {
  if (ticket.status !== "pending" && ticket.status !== "resolved") return;
  await tx
    .update(tickets)
    .set({ status: "open", ...(ticket.status === "resolved" ? { resolvedAt: null, resolvedBy: null } : {}) })
    .where(eq(tickets.id, ticket.id));
  await writeTicketEvent(tx, actor, {
    ticketId: ticket.id,
    type: "status_changed",
    field: "status",
    oldValue: ticket.status,
    newValue: "open",
    meta: { via: "email" },
  });
  if (ticket.status === "resolved") {
    await writeTicketEvent(tx, actor, { ticketId: ticket.id, type: "reopened", meta: { via: "email" } });
  }
}

// ---------------------------------------------------------------------------
// Jobs: follow-up work after an email is stored
// ---------------------------------------------------------------------------

export const TICKET_PROCESS_JOB = "ticket.process";

/** Job types this file knows how to run. The sweep hands these to runInboxJob. */
/** Recomputes SLA due dates after a policy or calendar change (lib/services/sla.ts). */
export const SLA_RECOMPUTE_JOB = "sla.recompute";

/**
 * Every job type the runner below claims and runs. Other areas add theirs
 * here, so claiming, retries and status live in one place.
 */
export const INBOX_JOB_TYPES = [
  EMAIL_SEND_JOB,
  NOTIFICATION_SEND_JOB,
  TICKET_PROCESS_JOB,
  SLA_RECOMPUTE_JOB,
  // Written out, not read from the engine: this list is built while the
  // module loads, and the engine imports this file back (engine -> tickets ->
  // intake). Whichever loads first, reading its binding here would crash.
  // `satisfies` keeps the compiler checking it's the same string.
  "workflows.run" satisfies typeof WORKFLOW_RUN_JOB,
  AI_STEP_JOB,
  // HR Runbooks: owner emails, task links and approvals after a change, and
  // each stakeholder's link email (lib/runbooks/notify.ts).
  RUNBOOK_EVENT_JOB,
  TASK_LINK_JOB,
  // Split and clone (v1.3): copying a file's bytes to the new ticket, and
  // the AI follow-up on a split or cloned ticket. Written out for the same
  // load-order reason as "workflows.run".
  "attachments.copy" satisfies typeof ATTACHMENT_COPY_JOB,
  "tickets.copy_followup" satisfies typeof TICKET_COPY_FOLLOWUP_JOB,
] as const;

/** Give up after this many failed attempts; the job is marked "failed" for an admin to see. */
const MAX_ATTEMPTS = 8;

/** A job stuck in "running" this long was interrupted (process died); it may be claimed again. */
const STALE_RUNNING_MS = 10 * 60 * 1000;

type JobOutcome = "done" | "busy";

const TicketProcessPayload = z.object({
  ticketId: z.string().uuid(),
  messageId: z.string().uuid(),
  trigger: z.enum(["ticket.created", "reply.received"]),
});

/** Workflows for the trigger, then the AI pipeline, then workflows for fields the AI changed. */
async function processTicket(payload: unknown): Promise<JobOutcome> {
  const { ticketId, messageId, trigger } = TicketProcessPayload.parse(payload);
  // eventKey: the inbound message, so a retried job never runs a rule twice.
  await runWorkflows({ ticketId, trigger, depth: 0, eventKey: messageId });
  // Taken just before the AI runs, so the engine can read what the AI
  // changed from ticket_events. From the database clock, like the events
  // themselves (D80): app/database clock drift could otherwise hide the AI's
  // own changes from the field.changed run.
  const since = await databaseNow();
  const ai = await runAiPipeline({ ticketId, messageId, trigger });
  if (ai.status === "busy") return "busy";
  if (ai.changedFields.length > 0) {
    await runWorkflows({ ticketId, trigger: "field.changed", depth: 1, eventKey: `${messageId}:ai`, since });
  }
  return "done";
}

/** The database's current time (clock_timestamp(), not the transaction start). */
async function databaseNow(): Promise<Date> {
  const rows = await getDb().execute<{ now: string | Date }>(sql`select clock_timestamp() as now`);
  return new Date(rows[0].now);
}

async function runHandler(type: string, payload: unknown): Promise<JobOutcome> {
  const data = payload as { messageId?: string; notificationId?: string };
  switch (type) {
    case EMAIL_SEND_JOB:
      await deliverOutboundMessage(z.string().uuid().parse(data.messageId));
      return "done";
    case NOTIFICATION_SEND_JOB:
      await deliverNotification(z.string().uuid().parse(data.notificationId));
      return "done";
    case TICKET_PROCESS_JOB:
      return processTicket(payload);
    case SLA_RECOMPUTE_JOB: {
      // Loaded on demand: the SLA service imports this file for its job runner.
      const { runSlaRecomputeJob } = await import("./sla");
      return runSlaRecomputeJob(payload);
    }
    case WORKFLOW_RUN_JOB:
      // Queued by tickets.update when a person, API key or MCP client edits a ticket.
      await runWorkflowJob(payload);
      return "done";
    case AI_STEP_JOB: {
      // An AI step a workflow asked for. "busy" while the ticket is held: retried without counting an attempt.
      const { runAiStepJob } = await import("@/lib/ai/step-job");
      return runAiStepJob(payload);
    }
    case RUNBOOK_EVENT_JOB: {
      // Loaded on demand: the runbook services import this file for runTicketJobs.
      const { runRunbookEventJob } = await import("@/lib/runbooks/notify");
      return runRunbookEventJob(payload);
    }
    case TASK_LINK_JOB: {
      const { runTaskLinkJob } = await import("@/lib/runbooks/notify");
      return runTaskLinkJob(payload);
    }
    case "attachments.copy": {
      // Loaded on demand: the copy code imports this file for the job runner.
      const { runAttachmentCopyJob } = await import("./attachment-copy");
      return runAttachmentCopyJob(payload);
    }
    case "tickets.copy_followup": {
      const { runCopyFollowupJob } = await import("./ticket-copy");
      return runCopyFollowupJob(payload);
    }
    default:
      throw new Error(`Unknown job type: ${type}`);
  }
}

/**
 * Run one inbox job if it is due. Safe to call twice and from two places at
 * once (after() and the sweep): claiming flips the row to "running" in one
 * UPDATE, so only one caller wins.
 */
// "Due" is judged by the database's clock, the same clock that set run_after
// (default now()). A JS Date would be off by the app server's clock skew, and
// is cut to milliseconds: a job queued and claimed within the same
// millisecond would look not yet due and wait for the next sweep.
const dbNow = sql`now()`;

export async function runInboxJob(jobId: string): Promise<"done" | "busy" | "failed" | "retry" | "skipped"> {
  const db = getDb();
  const [job] = await db
    .update(jobs)
    .set({ status: "running" })
    .where(
      and(
        eq(jobs.id, jobId),
        inArray(jobs.type, [...INBOX_JOB_TYPES]),
        or(
          and(eq(jobs.status, "pending"), lte(jobs.runAfter, dbNow)),
          and(eq(jobs.status, "running"), lt(jobs.updatedAt, new Date(Date.now() - STALE_RUNNING_MS))),
        ),
      ),
    )
    .returning();
  if (!job) return "skipped";

  try {
    const outcome = await runHandler(job.type, job.payload);
    if (outcome === "busy") {
      // The AI is busy with this ticket: try again in a minute, without
      // counting it as a failure.
      await db
        .update(jobs)
        .set({ status: "pending", runAfter: new Date(Date.now() + 60_000) })
        .where(eq(jobs.id, job.id));
      return "busy";
    }
    await db.update(jobs).set({ status: "done", lastError: null }).where(eq(jobs.id, job.id));
    return "done";
  } catch (err) {
    const attempts = job.attempts + 1;
    const message = err instanceof Error ? err.message : String(err);
    // Back off: 1, 2, 4, 8 ... minutes, at most an hour.
    const delayMs = Math.min(2 ** (attempts - 1), 60) * 60_000;
    await db
      .update(jobs)
      .set({
        status: attempts >= MAX_ATTEMPTS ? "failed" : "pending",
        attempts,
        lastError: message.slice(0, 1000),
        runAfter: new Date(Date.now() + delayMs),
      })
      .where(eq(jobs.id, job.id));
    console.error(`jobs: ${job.type} ${job.id} failed (attempt ${attempts})`, err);
    return attempts >= MAX_ATTEMPTS ? "failed" : "retry";
  }
}

/** The name agreed for the sweep. Runs any inbox job type, not only ticket.process. */
export const processTicketJob = runInboxJob;

/** Emails already queued go out before workflows and the AI run for the ticket. */
const JOB_ORDER: Record<string, number> = { [EMAIL_SEND_JOB]: 0, [NOTIFICATION_SEND_JOB]: 1, [TICKET_PROCESS_JOB]: 2 };

/**
 * Run every due inbox job for one ticket, including jobs created while
 * running (an AI reply queues an email.send). Called from after() once intake
 * or a reply has returned. Anything that fails stays pending for the sweep.
 */
export async function runTicketJobs(ticketId: string): Promise<void> {
  const db = getDb();
  const tried = new Set<string>();
  for (let round = 0; round < 5; round++) {
    const due = await db
      .select({ id: jobs.id, type: jobs.type })
      .from(jobs)
      .where(
        and(
          eq(jobs.status, "pending"),
          lte(jobs.runAfter, dbNow),
          inArray(jobs.type, [...INBOX_JOB_TYPES]),
          sql`${jobs.payload}->>'ticketId' = ${ticketId}`,
        ),
      );
    const fresh = due.filter((j) => !tried.has(j.id)).sort((a, b) => (JOB_ORDER[a.type] ?? 9) - (JOB_ORDER[b.type] ?? 9));
    if (fresh.length === 0) return;
    for (const job of fresh) {
      tried.add(job.id);
      await runInboxJob(job.id);
    }
  }
}
