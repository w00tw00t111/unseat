// Message service: storing messages and sending replies by email.
//
// How an outbound email works (a reply, an acknowledgement, a verified agent
// email reply):
//   1. A `messages` row is saved with the Message-ID we will send it under,
//      plus a `jobs` row ("email.send"), in the same transaction as the rest
//      of the change. Nothing is lost if the process dies right after.
//   2. Right after the response, the job runs and sends the email.
//   3. If sending fails the job stays pending and /api/internal/sweep retries
//      it (Rule 5). Resend's idempotency key stops a retry from sending twice.

import "server-only";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { getBlobStore } from "@/lib/adapters/blob";
import { getEmailAdapter } from "@/lib/adapters/email";
import type { EmailAddress, OutboundAttachment, OutboundEmail } from "@/lib/adapters/email/types";
import { getDb, type Db } from "@/lib/db/client";
import { attachments, jobs, mailboxes, messages, rateLimits, ticketRecipients, tickets, users } from "@/lib/db/schema";
import { autoSubmittedFor, NO_REPLY_SENDERS } from "@/lib/email/auto-reply";
import { domainOf, normalizeAddress, stripPlusTag } from "@/lib/email/headers";
import { withSubjectToken } from "@/lib/email/threading";
import { getSettings } from "@/lib/settings";
import { NotFound } from "@/lib/errors";

/** A database handle or an open transaction. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

export const EMAIL_SEND_JOB = "email.send";

export type SupportSender = {
  address: string;
  name: string;
  domain: string;
  /** Every address that means "us", without plus tags. */
  allAddresses: string[];
  /** The domains of those addresses (where "+n-<token>" Reply-To addresses live). */
  domains: string[];
};

/**
 * Is this one of our own addresses? "help+anything@acme.example" counts too:
 * notification Reply-To addresses use plus tags, and mail to or from them must
 * never trigger automatic replies (that is how mail loops start).
 */
export function isOwnAddress(sender: SupportSender, address: string): boolean {
  return sender.allAddresses.includes(stripPlusTag(address));
}

/** At most this many automatic emails (workflow replies) per sender per hour. */
export const AUTOMATIC_REPLIES_PER_HOUR = 3;

/**
 * Loop protection for email nobody typed, such as the "we got your message"
 * workflow. Two mail robots answering each other would otherwise trade
 * emails forever. Refuses no-reply and bounce senders and our own addresses,
 * then counts one email for this sender in the current hour. The counter
 * lives in Postgres so it works on serverless, where each request may run in
 * a fresh process.
 */
export async function allowAutomaticReply(
  db: DbOrTx,
  sender: SupportSender,
  address: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const to = normalizeAddress(address);
  if (NO_REPLY_SENDERS.test(to)) return { ok: false, reason: "the requester's address doesn't take replies" };
  if (isOwnAddress(sender, to)) return { ok: false, reason: "the requester is our own support address" };
  const key = `auto-reply:${to}`;
  const [row] = await db
    .insert(rateLimits)
    .values({ key, count: 1, windowStart: new Date() })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        // A window older than an hour starts over at 1; otherwise add one.
        count: sql`case when ${rateLimits.windowStart} < now() - interval '1 hour' then 1 else ${rateLimits.count} + 1 end`,
        windowStart: sql`case when ${rateLimits.windowStart} < now() - interval '1 hour' then now() else ${rateLimits.windowStart} end`,
      },
    })
    .returning({ count: rateLimits.count });
  if (row.count > AUTOMATIC_REPLIES_PER_HOUR) {
    return { ok: false, reason: `this sender already got ${AUTOMATIC_REPLIES_PER_HOUR} automatic emails in the last hour` };
  }
  return { ok: true };
}

/**
 * Who our emails come from. Order: the default mailbox row, then the support
 * address saved in settings, then the SUPPORT_EMAIL env var.
 */
export async function getSupportSender(db: DbOrTx = getDb()): Promise<SupportSender> {
  const boxes = await db.select({ address: mailboxes.address, isDefault: mailboxes.isDefault }).from(mailboxes);
  const { org, branding } = await getSettings(["org", "branding"], db);
  const address = normalizeAddress(
    boxes.find((b) => b.isDefault)?.address ?? org.supportAddress ?? process.env.SUPPORT_EMAIL ?? "support@localhost",
  );
  const name = branding.helpdeskName || org.name || "Support";
  // Every address that means "us". We never send automatic mail to these.
  const allAddresses = [
    ...new Set(
      [address, ...boxes.map((b) => b.address), org.supportAddress, process.env.SUPPORT_EMAIL]
        .filter((a): a is string => Boolean(a))
        .map(stripPlusTag),
    ),
  ];
  const domains = [...new Set(allAddresses.map(domainOf).filter(Boolean))];
  return { address, name, domain: domainOf(address) || "localhost", allAddresses, domains };
}

/**
 * Queue an outbound message for sending. Call inside the transaction that
 * stored it. `idempotencyKey` defaults to one per message; intake passes its
 * own for emailed agent replies so the same inbound email is never forwarded
 * twice (the unique key makes a second insert do nothing).
 */
export async function queueEmailSend(
  tx: DbOrTx,
  input: { messageId: string; ticketId: string; idempotencyKey?: string },
): Promise<string> {
  const idempotencyKey = input.idempotencyKey ?? `${EMAIL_SEND_JOB}:${input.messageId}`;
  const [row] = await tx
    .insert(jobs)
    .values({
      type: EMAIL_SEND_JOB,
      payload: { messageId: input.messageId, ticketId: input.ticketId },
      idempotencyKey,
    })
    .onConflictDoNothing({ target: jobs.idempotencyKey })
    .returning({ id: jobs.id });
  if (row) return row.id;
  const [existing] = await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.idempotencyKey, idempotencyKey));
  return existing.id;
}

/**
 * Who gets a public reply: the requester, plus everyone they CC'd on their
 * latest email, plus the ticket's extra recipients (ticket_recipients: people
 * an agent added, or the requester of a ticket merged into this one). Our own
 * addresses, the requester and repeats are left out.
 */
async function replyRecipients(
  db: DbOrTx,
  ticketId: string,
  requester: EmailAddress,
  sender: SupportSender,
): Promise<{ cc: EmailAddress[]; inReplyTo?: string; references: string[] }> {
  const inbound = await db
    .select({ to: messages.to, cc: messages.cc, emailMessageId: messages.emailMessageId })
    .from(messages)
    .where(and(eq(messages.ticketId, ticketId), eq(messages.direction, "in"), eq(messages.visibility, "public")))
    .orderBy(desc(messages.createdAt))
    .limit(20);

  const skip = new Set([normalizeAddress(requester.address)]);
  const cc: EmailAddress[] = [];
  for (const person of [...(inbound[0]?.to ?? []), ...(inbound[0]?.cc ?? [])]) {
    const address = normalizeAddress(person.address);
    if (skip.has(address) || isOwnAddress(sender, address)) continue;
    skip.add(address);
    cc.push(person);
  }
  // Read here rather than through lib/services/recipients.ts, which imports
  // this file (getSupportSender) and would make a circular import.
  const extra = await db
    .select({ address: ticketRecipients.address, name: ticketRecipients.name })
    .from(ticketRecipients)
    .where(and(eq(ticketRecipients.ticketId, ticketId), isNull(ticketRecipients.removedAt)))
    .orderBy(asc(ticketRecipients.createdAt), asc(ticketRecipients.address));
  for (const person of extra) {
    const address = normalizeAddress(person.address);
    if (skip.has(address) || isOwnAddress(sender, address)) continue;
    skip.add(address);
    cc.push(person.name ? { address, name: person.name } : { address });
  }

  // References: the requester's earlier Message-IDs, oldest first, so their
  // mail client threads our reply and their next reply finds this ticket.
  const references = inbound
    .map((m) => m.emailMessageId)
    .filter((id): id is string => Boolean(id))
    .reverse();
  return { cc, inReplyTo: references[references.length - 1], references };
}

/** Send one stored outbound message. Safe to call twice (idempotent at Resend). */
export async function deliverOutboundMessage(messageId: string, db: Db = getDb()): Promise<void> {
  const [row] = await db
    .select({
      message: messages,
      ticketNumber: tickets.number,
      subject: tickets.subject,
      requesterEmail: users.email,
      requesterName: users.name,
    })
    .from(messages)
    .innerJoin(tickets, eq(tickets.id, messages.ticketId))
    .innerJoin(users, eq(users.id, tickets.requesterId))
    .where(eq(messages.id, messageId));
  if (!row) throw new NotFound(`Message ${messageId} not found`);
  const { message } = row;

  // Internal notes and inbound mail are never emailed (prod Section 9).
  if (message.direction !== "out" || message.visibility !== "public" || !message.emailMessageId) return;

  const sender = await getSupportSender(db);
  const requester = { address: row.requesterEmail, name: row.requesterName };

  // A directed notice: a system message with its own In-Reply-To goes only
  // to the people on its To line, threaded under that one email. Merge uses
  // it to tell a merged ticket's requester, in the email thread they already
  // have, where their request went. Replies typed by people take the usual
  // path below (an emailed agent reply keeps the agent's own In-Reply-To on
  // its row, which must not redirect it).
  const directed = message.authorType === "system" && Boolean(message.inReplyTo) && message.to.length > 0;
  // Never send automatic mail to ourselves: that is how mail loops start.
  const to = directed ? message.to.filter((person) => !isOwnAddress(sender, person.address)) : [requester];
  if (to.length === 0 || to.some((person) => isOwnAddress(sender, person.address))) return;

  const thread = directed
    ? { cc: [], inReplyTo: message.inReplyTo!, references: [message.inReplyTo!] }
    : await replyRecipients(db, message.ticketId, requester, sender);
  const subject = row.subject.toLowerCase().startsWith("re:") ? row.subject : `Re: ${row.subject}`;

  const files = await db.select().from(attachments).where(eq(attachments.messageId, message.id)).orderBy(asc(attachments.createdAt), asc(attachments.id));

  const email: OutboundEmail = {
    from: { address: sender.address, name: sender.name },
    to,
    cc: thread.cc,
    replyTo: { address: sender.address, name: sender.name },
    subject: withSubjectToken(subject, row.ticketNumber),
    text: message.bodyText,
    ...(message.bodyHtmlSanitized ? { html: emailHtml(message.bodyHtmlSanitized, files) } : {}),
    messageId: message.emailMessageId,
    inReplyTo: thread.inReplyTo,
    references: thread.references,
    autoSubmitted: autoSubmittedFor(message.authorType),
    ...(files.length ? { attachments: await loadFileContents(files) } : {}),
  };
  await getEmailAdapter().send(email);
}

type AttachmentRow = typeof attachments.$inferSelect;

/**
 * The stored HTML of a reply, ready for email: pictures point at the inline
 * parts sent with it (cid:...) instead of the app's URL, which needs a
 * sign-in. A picture with no inline part can't be shown, so it's left out.
 */
export function emailHtml(html: string, files: Pick<AttachmentRow, "id" | "inline" | "contentId">[]): string {
  const cids = new Map(files.flatMap((f) => (f.inline && f.contentId ? [[f.id, f.contentId] as const] : [])));
  return html.replace(/<img\b[^>]*>/gi, (tag) => {
    const match = /src="\/api\/attachments\/([0-9a-f-]{36})"/i.exec(tag);
    if (!match) return tag;
    const cid = cids.get(match[1].toLowerCase());
    return cid ? tag.replace(match[0], `src="cid:${cid}"`) : "";
  });
}

/** Read each file's bytes from blob storage. A missing file throws, so the send job retries. */
async function loadFileContents(files: AttachmentRow[]): Promise<OutboundAttachment[]> {
  const store = getBlobStore();
  if (!store) throw new Error("Can't send attachments: no file storage is configured");
  return Promise.all(
    files.map(async (file) => ({
      filename: file.filename,
      contentType: file.contentType,
      content: Buffer.from(await new Response(await store.get(file.blobKey)).arrayBuffer()),
      ...(file.inline && file.contentId ? { contentId: file.contentId } : {}),
    })),
  );
}
