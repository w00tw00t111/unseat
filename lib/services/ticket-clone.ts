// Clone: start new, independent tickets with the same details as an
// existing one, e.g. the same access request for five new starters. No
// messages move and the original is unchanged, apart from a `cloned` event
// and a cloned_from link per copy.
//
// What a copy takes (each a tickbox in the dialog): the description (the
// original's first message, with no Message-ID so it never threads), its
// files, priority, category, department, tags, custom fields, and, when
// asked, the assignee, the people added to the ticket and the extra reply
// recipients. Never copied: other messages, email ids, status, SLA state,
// the AI summary and history. Files are copied byte for byte through the
// BlobStore (lib/services/attachment-copy.ts), never shared.

import "server-only";
import { and, asc, eq, isNull, isNotNull } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { assertTicketVisible } from "@/lib/auth/ticket-access";
import { getBlobStore } from "@/lib/adapters/blob";
import { getDb } from "@/lib/db/client";
import { attachments, messages, ticketCollaborators, ticketRecipients, tickets, users } from "@/lib/db/schema";
import { Conflict, NotFound } from "@/lib/errors";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { copiedCustom, rewriteImageIds } from "@/lib/tickets/copy-fields";
import { planCopies, runCopiesNow, type PlannedCopy } from "./attachment-copy";
import { addCollaboratorsInTx } from "./collaborators";
import { addRecipientInTx } from "./recipients";
import type { Tx } from "./messages";
import { syncSla } from "./sla-engine";
import { addLinkInTx } from "./ticket-links";
import { activeTicketFields } from "./tickets";
import { acknowledgementTemplate, customValues, type CustomValue, findOrCreateRequester, insertNewTicket, queueCopyFollowup, queueRequesterEmail, renderNotice } from "./ticket-copy";
import { parseInput } from "./shared";

/** Most copies one clone makes. Each is its own ticket, link and event. */
export const MAX_CLONES = 20;

export const CloneIncludeInput = z.object({
  description: z.boolean().default(true),
  attachments: z.boolean().default(true),
  priority: z.boolean().default(true),
  category: z.boolean().default(true),
  team: z.boolean().default(true),
  tags: z.boolean().default(true),
  custom: z.boolean().default(true),
  assignee: z.boolean().default(false),
  collaborators: z.boolean().default(false),
  recipients: z.boolean().default(false),
});

export const CloneTicketInput = z.object({
  number: z.number().int().positive(),
  /** One entry per new ticket. Left-out fields: the original's requester, "Copy of <subject>". */
  copies: z
    .array(z.object({ requesterEmail: z.string().trim().email().optional(), subject: z.string().trim().min(1).max(500).optional() }))
    .min(1)
    .max(MAX_CLONES),
  include: CloneIncludeInput.default({
    description: true,
    attachments: true,
    priority: true,
    category: true,
    team: true,
    tags: true,
    custom: true,
    assignee: false,
    collaborators: false,
    recipients: false,
  }),
  /** Send each copy's requester the usual acknowledgement email. Off by default. */
  acknowledge: z.boolean().default(false),
});
export type CloneTicketInput = z.input<typeof CloneTicketInput>;

export type CloneResult = { newNumbers: number[]; copiedFiles: number; warnings: string[] };

export const CloneDefaultsInput = z.object({ number: z.number().int().positive() });

export type CloneDefaults = {
  subject: string;
  requesterEmail: string;
  /** Files on the description; their total decides whether "files" starts ticked. */
  files: { count: number; bytes: number };
  hasDescription: boolean;
  collaborators: number;
  recipients: number;
  /** The custom fields "Custom fields" would copy, with their values. */
  custom: CustomValue[];
};

/** Load the original and check the actor may clone it. */
async function loadOriginal(tx: Tx, actor: Actor, number: number) {
  const [ticket] = await tx.select().from(tickets).where(eq(tickets.number, number));
  const missing = `Ticket #${number} not found`;
  if (!ticket) throw new NotFound(missing);
  assertCan(actor, "ticket.read", { requesterId: ticket.requesterId });
  await assertTicketVisible(actor, ticket, tx, missing);
  assertCan(actor, "ticket.clone", { requesterId: ticket.requesterId });
  // Its conversation now lives on the ticket it was merged into.
  if (ticket.mergedIntoId) throw new Conflict(`#${number} was merged into another ticket; clone that ticket instead`);
  // Runbooks are started from a template, which makes the tasks too.
  if (ticket.runbookId) throw new Conflict("Runbook tickets and their tasks can't be cloned. Start a new runbook instead.");
  return ticket;
}

async function firstMessage(tx: Tx, ticketId: string) {
  const [first] = await tx.select().from(messages).where(eq(messages.ticketId, ticketId)).orderBy(asc(messages.createdAt), asc(messages.id)).limit(1);
  return first ?? null;
}

/** What the clone dialog starts with. */
export async function cloneDefaults(actor: Actor, input: z.input<typeof CloneDefaultsInput>): Promise<CloneDefaults> {
  const { number } = parseInput(CloneDefaultsInput, input);
  return getDb().transaction(async (tx) => {
    const original = await loadOriginal(tx, actor, number);
    const [requester] = await tx.select({ email: users.email }).from(users).where(eq(users.id, original.requesterId));
    const first = await firstMessage(tx, original.id);
    const files = first ? await tx.select({ size: attachments.size }).from(attachments).where(eq(attachments.messageId, first.id)) : [];
    const people = await tx.select({ id: ticketCollaborators.userId }).from(ticketCollaborators).where(eq(ticketCollaborators.ticketId, original.id));
    const extra = await tx
      .select({ address: ticketRecipients.address })
      .from(ticketRecipients)
      .where(and(eq(ticketRecipients.ticketId, original.id), isNull(ticketRecipients.removedAt)));
    return {
      subject: `Copy of ${original.subject}`.slice(0, 500),
      requesterEmail: requester?.email ?? "",
      files: { count: files.length, bytes: files.reduce((sum, f) => sum + f.size, 0) },
      hasDescription: Boolean(first),
      collaborators: people.length,
      recipients: extra.length,
      custom: customValues(await activeTicketFields(tx), original.custom),
    };
  });
}

export async function clone(actor: Actor, input: CloneTicketInput): Promise<CloneResult> {
  const data = parseInput(CloneTicketInput, input);
  assertCan(actor, "ticket.clone");
  const store = getBlobStore();

  const outcome = await getDb().transaction(async (tx) => {
    const original = await loadOriginal(tx, actor, data.number);
    const warnings: string[] = [];
    const defs = await activeTicketFields(tx);
    const custom = data.include.custom ? copiedCustom(defs.map((d) => ({ key: d.key, dependsOn: d.dependsOn, archived: false })), original.custom) : {};
    const first = data.include.description ? await firstMessage(tx, original.id) : null;
    const files =
      first && data.include.attachments
        ? await tx
            .select()
            .from(attachments)
            .where(and(eq(attachments.messageId, first.id), isNotNull(attachments.uploadedAt)))
            .orderBy(asc(attachments.createdAt), asc(attachments.id))
        : [];
    if (files.length && !store) warnings.push("Files weren't copied: no file storage is set up");
    const collaboratorIds = data.include.collaborators
      ? (await tx.select({ id: ticketCollaborators.userId }).from(ticketCollaborators).where(eq(ticketCollaborators.ticketId, original.id))).map((r) => r.id)
      : [];
    const extraRecipients = data.include.recipients
      ? await tx
          .select({ address: ticketRecipients.address, name: ticketRecipients.name })
          .from(ticketRecipients)
          .where(and(eq(ticketRecipients.ticketId, original.id), isNull(ticketRecipients.removedAt)))
      : [];
    const [originalRequester] = await tx.select({ id: users.id, email: users.email, name: users.name }).from(users).where(eq(users.id, original.requesterId));
    const ackTemplate = data.acknowledge ? await acknowledgementTemplate(tx) : null;

    const newNumbers: number[] = [];
    const planned: PlannedCopy[] = [];
    for (const [index, copy] of data.copies.entries()) {
      const requester = copy.requesterEmail ? await findOrCreateRequester(tx, copy.requesterEmail) : originalRequester;
      const subject = copy.subject ?? `Copy of ${original.subject}`.slice(0, 500);
      const values = {
        subject,
        requesterId: requester.id,
        channel: original.channel,
        status: "new" as const,
        priority: data.include.priority ? original.priority : ("normal" as const),
        category: data.include.category ? original.category : null,
        tags: data.include.tags ? original.tags : [],
        teamId: data.include.team ? original.teamId : null,
        assigneeId: data.include.assignee ? original.assigneeId : null,
        custom,
        // A copy of a confidential ticket is just as confidential.
        confidential: original.confidential,
        createdVia: "clone" as const,
      };
      const created = await insertNewTicket(tx, actor, values, { fromTicketNumber: original.number, ...(data.copies.length > 1 ? { copy: index + 1, of: data.copies.length } : {}) });

      if (first) {
        // The description, as written, but outside email threading.
        const [description] = await tx
          .insert(messages)
          .values({
            ticketId: created.id,
            channel: first.channel,
            direction: first.direction,
            visibility: first.visibility,
            authorType: first.authorType,
            authorId: first.authorId,
            fromAddress: first.fromAddress,
            to: first.to,
            cc: first.cc,
            bodyText: first.bodyText,
          })
          .returning({ id: messages.id });
        const copies =
          files.length && store
            ? await planCopies(tx, { files, target: { ticketId: created.id, messageId: description.id }, keepInline: true, uploadedBy: actor.type === "user" ? actor.id : null })
            : [];
        planned.push(...copies);
        // Pictures in the HTML point at this ticket's own copies (or are dropped).
        if (first.bodyHtmlSanitized) {
          await tx.update(messages).set({ bodyHtmlSanitized: rewriteImageIds(first.bodyHtmlSanitized, copies) }).where(eq(messages.id, description.id));
        }
        await writeTicketEvent(tx, actor, {
          ticketId: created.id,
          type: "message_added",
          meta: {
            via: actor.type,
            messageId: description.id,
            direction: first.direction,
            visibility: first.visibility,
            authorType: first.authorType,
            copiedFrom: original.number,
            ...(copies.length ? { attachments: copies.map((c) => ({ id: c.copyId, filename: files.find((f) => f.id === c.sourceId)!.filename })) } : {}),
          },
        });
      }

      if (collaboratorIds.length) await addCollaboratorsInTx(tx, actor, created, collaboratorIds);
      // The recipients service skips the copy's own requester, our own
      // addresses and repeats, and writes recipient_added.
      for (const person of extraRecipients) {
        await addRecipientInTx(tx, actor, created.id, { address: person.address, name: person.name, reason: "agent", meta: { via: "clone" } });
      }

      await addLinkInTx(tx, actor, { source: created, target: { id: original.id, number: original.number }, type: "cloned_from" });
      await writeTicketEvent(tx, actor, { ticketId: original.id, type: "cloned", meta: { newTicketNumber: created.number } });
      // A fresh SLA, as for any new ticket.
      await syncSla(tx, actor, created.id);

      if (ackTemplate) {
        const text = await renderNotice(tx, ackTemplate, { number: created.number, subject, status: "new", priority: values.priority, category: values.category }, requester);
        const sent = await queueRequesterEmail(tx, actor, { ticket: created, channel: original.channel, requester, text, kind: "clone_ack" });
        if (!sent.sent) warnings.push(`#${created.number}: the requester wasn't emailed: ${sent.reason}`);
      }
      await queueCopyFollowup(tx, { ticketId: created.id, mode: "new", eventKey: `clone:${created.id}` });
      newNumbers.push(created.number);
    }
    return { newNumbers, planned, warnings };
  });

  // Small file copies finish in this request; big ones are left to the job runner.
  await runCopiesNow(outcome.planned).catch((err: unknown) => console.error("clone: file copy will be retried", err));
  return { newNumbers: outcome.newNumbers, copiedFiles: outcome.planned.length, warnings: outcome.warnings };
}
