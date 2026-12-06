// Unmerge: put a merged ticket back on its own (spec 5.8).
//
// Possible because every merge wrote a ticket_merges row listing exactly
// what it moved and added. Unmerge moves those messages and files back,
// reopens the ticket as it was, and takes back from the primary what the
// merge added, but only what nothing else needs any more:
// - messages that arrived on the primary after the merge stay there, even
//   from this requester (the agent can split them out afterwards);
// - a tag, recipient or person stays when another merged ticket still
//   brings it, or a recipient or person has written on the primary since;
// - a field goes back only if it still holds the value the merge set, and
//   no other ticket from the same merge is still merged.
//
// Any agent who can see both tickets may unmerge: it's fully recorded and
// reversible. One transaction; both tickets are locked sorted by id.

import "server-only";
import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb } from "@/lib/db/client";
import { attachments, messages, ticketCollaborators, ticketLinks, ticketMerges, tickets, users } from "@/lib/db/schema";
import type { MergeFieldChange } from "@/lib/db/schema/merges";
import { AI_STATES, TICKET_STATUSES } from "@/lib/db/schema/enums";
import { normalizeAddress } from "@/lib/email/headers";
import { Conflict, ValidationFailed } from "@/lib/errors";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import type { FieldDefForSchema } from "@/lib/fields/schema";
import type { DbOrTx, Tx } from "./messages";
import { removeRecipientInTx } from "./recipients";
import { parseInput } from "./shared";
import { syncSla } from "./sla-engine";
import { assertVisible, fieldDefs, lockTickets, notFound, queueNotice, recipientsOf, ticketById, ticketsByNumber, type MergeTicket } from "./ticket-merge-shared";
import { renderNotice } from "./ticket-merge";
import { runPendingWork, update } from "./tickets";

// ---------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------

export const PreviewUnmergeInput = z.object({ number: z.number().int().positive() });

export const UnmergeInput = PreviewUnmergeInput.extend({
  /** Email the requester that their request is on its own ticket again (off by default). */
  notifyRequester: z.boolean().default(false),
  /** The notice text. {ticket}, {subject} and {primary} are filled in. */
  noticeText: z.string().trim().min(1).max(5000).optional(),
});

export const DEFAULT_UNMERGE_NOTICE = 'Sorry for the mix-up: your request {ticket} "{subject}" is back on its own ticket. Reply to this email to add anything.';

// ---------------------------------------------------------------------------
// Shapes returned to callers
// ---------------------------------------------------------------------------

/** A message that arrived on the primary after the merge, from this ticket's requester. It stays. */
export type KeptMessage = { id: string; createdAt: string; from: string | null; preview: string };

/** A field the merge changed that unmerge leaves alone, and why. */
export type FieldLeft = { field: string; label: string; reason: string };

export type UnmergePreviewDto = {
  number: number;
  subject: string;
  requester: { name: string; email: string };
  primary: { number: number; subject: string };
  mergedAt: string | null;
  mergedBy: string | null;
  /** The status the ticket goes back to. */
  restoresStatus: MergeTicket["status"];
  movesBack: { messages: number; attachments: number };
  keptOnPrimary: KeptMessage[];
  fieldsReverted: { field: string; label: string }[];
  fieldsLeft: FieldLeft[];
  tagsRemoved: string[];
  recipientsRemoved: string[];
  collaboratorsRemoved: string[];
  defaultNotice: string;
};

export type UnmergeResult = {
  number: number;
  primaryNumber: number;
  movedBack: number;
  keptOnPrimary: KeptMessage[];
  fieldsLeft: FieldLeft[];
  warnings: string[];
};

// ---------------------------------------------------------------------------
// The plan: what unmerge will do, worked out the same way for preview and run
// ---------------------------------------------------------------------------

type MergeRecord = typeof ticketMerges.$inferSelect;

type UnmergePlan = {
  secondary: MergeTicket;
  primary: MergeTicket;
  record: MergeRecord;
  moveBack: string[];
  moveBackFiles: string[];
  keptOnPrimary: KeptMessage[];
  revert: MergeFieldChange[];
  fieldsLeft: FieldLeft[];
  removeTags: string[];
  removeRecipients: string[];
  removeCollaborators: string[];
  /** Tickets merged into this one earlier, flattened onto the primary by this merge: they point back here again. */
  flattenedBack: string[];
  defs: FieldDefForSchema[];
};

const BUILT_IN_LABELS: Record<string, string> = { status: "Status", priority: "Priority", category: "Category", assignee: "Assignee", team: "Department" };

function labelOf(field: string, defs: FieldDefForSchema[]): string {
  if (BUILT_IN_LABELS[field]) return BUILT_IN_LABELS[field];
  const key = field.replace(/^custom\./, "");
  return defs.find((d) => d.key === key)?.label ?? key;
}

function currentValue(ticket: MergeTicket, field: string): unknown {
  switch (field) {
    case "status":
      return ticket.status;
    case "priority":
      return ticket.priority;
    case "category":
      return ticket.category;
    case "assignee":
      return ticket.assigneeId;
    case "team":
      return ticket.teamId;
    default:
      return ticket.custom[field.replace(/^custom\./, "")] ?? null;
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The top field of each dependent dropdown chain, so a chain is reverted all together or not at all. */
function chainRootOf(defs: FieldDefForSchema[], key: string): string {
  const byKey = new Map(defs.map((d) => [d.key, d]));
  let current = byKey.get(key);
  const seen = new Set<string>();
  while (current?.dependsOn && byKey.has(current.dependsOn) && !seen.has(current.key)) {
    seen.add(current.key);
    current = byKey.get(current.dependsOn);
  }
  return current?.key ?? key;
}

async function planUnmerge(db: DbOrTx, actor: Actor, number: number, tx: Tx | null): Promise<UnmergePlan> {
  let [secondary] = await ticketsByNumber(db, [number]);
  if (!secondary) throw notFound(number);
  await assertVisible(db, actor, secondary);
  if (!secondary.mergedIntoId) throw new Conflict(`#${number} isn't merged.`);
  const primaryId = secondary.mergedIntoId;
  if (tx) {
    await lockTickets(tx, [secondary.id, primaryId]);
    [secondary] = await ticketsByNumber(tx, [number]);
    if (secondary.mergedIntoId !== primaryId) throw new Conflict(`#${number} changed while you were unmerging. Reload and try again.`);
  }
  const primary = await ticketById(db, primaryId);
  if (!primary) throw notFound(number);
  // The primary's conversation changes too, so the actor must see it.
  await assertVisible(db, actor, primary);

  const [record] = await db.select().from(ticketMerges).where(and(eq(ticketMerges.secondaryId, secondary.id), isNull(ticketMerges.unmergedAt)));
  if (!record) throw new Conflict(`There's no merge record for #${number}, so it can't be unmerged.`);

  // Messages the merge moved that are still on the primary (a split may have moved some on).
  const moveBack = record.movedMessageIds.length
    ? (await db.select({ id: messages.id }).from(messages).where(and(inArray(messages.id, record.movedMessageIds), eq(messages.ticketId, primary.id)))).map((m) => m.id)
    : [];
  const moveBackFiles = record.movedAttachmentIds.length && moveBack.length
    ? (await db.select({ id: attachments.id }).from(attachments).where(and(inArray(attachments.id, record.movedAttachmentIds), inArray(attachments.messageId, moveBack)))).map((a) => a.id)
    : [];

  // What this requester wrote on the primary after the merge: it stays there.
  const keptRows = secondary.mergedAt
    ? await db
        .select({ id: messages.id, createdAt: messages.createdAt, from: messages.fromAddress, body: messages.bodyText })
        .from(messages)
        .where(
          and(
            eq(messages.ticketId, primary.id),
            eq(messages.authorId, secondary.requesterId),
            sql`${messages.createdAt} > ${secondary.mergedAt.toISOString()}::timestamptz`,
            ...(moveBack.length ? [notInArray(messages.id, moveBack)] : []),
          ),
        )
    : [];
  const keptOnPrimary = keptRows.map((m) => ({ id: m.id, createdAt: m.createdAt.toISOString(), from: m.from, preview: m.body.slice(0, 160) }));

  // What other tickets still merged into the primary bring with them.
  const others = (await db.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.mergedIntoId, primary.id), sql`${tickets.id} <> ${secondary.id}`))).map((t) => t.id);
  const otherTickets = others.length ? await db.select({ tags: tickets.tags, requesterEmail: users.email }).from(tickets).innerJoin(users, eq(users.id, tickets.requesterId)).where(inArray(tickets.id, others)) : [];
  const otherTags = new Set(otherTickets.flatMap((t) => t.tags.map((tag) => tag.toLowerCase())));
  const otherAddresses = new Set([...otherTickets.map((t) => normalizeAddress(t.requesterEmail)), ...(await recipientsOf(db, others)).map((r) => normalizeAddress(r.address))]);
  const otherCollaborators = new Set(
    others.length ? (await db.select({ userId: ticketCollaborators.userId }).from(ticketCollaborators).where(inArray(ticketCollaborators.ticketId, others))).map((c) => c.userId) : [],
  );

  // Who has written on the primary, not counting the messages going back.
  const writers = await db
    .select({ from: messages.fromAddress, authorId: messages.authorId })
    .from(messages)
    .where(and(eq(messages.ticketId, primary.id), ...(moveBack.length ? [notInArray(messages.id, moveBack)] : [])));
  const writerAddresses = new Set(writers.map((w) => (w.from ? normalizeAddress(w.from) : "")).filter(Boolean));
  const writerIds = new Set(writers.map((w) => w.authorId).filter(Boolean));

  const primaryTags = new Set(primary.tags.map((t) => t.toLowerCase()));
  const removeTags = record.addedTags.filter((tag) => primaryTags.has(tag) && !otherTags.has(tag));
  const activeOnPrimary = new Set((await recipientsOf(db, [primary.id])).map((r) => r.address));
  const removeRecipients = record.addedRecipients.filter((a) => activeOnPrimary.has(a) && !otherAddresses.has(a) && !writerAddresses.has(a));
  const onPrimary = new Set(
    record.addedCollaborators.length
      ? (await db.select({ userId: ticketCollaborators.userId }).from(ticketCollaborators).where(and(eq(ticketCollaborators.ticketId, primary.id), inArray(ticketCollaborators.userId, record.addedCollaborators)))).map((c) => c.userId)
      : [],
  );
  const removeCollaborators = record.addedCollaborators.filter((id) => onPrimary.has(id) && !otherCollaborators.has(id) && !writerIds.has(id) && id !== primary.assigneeId);

  // Fields: back only if untouched since, and this merge is fully undone.
  const defs = await fieldDefs(db);
  const groupId = (record.secondaryBefore as { groupId?: string }).groupId;
  const [sibling] = groupId
    ? await db
        .select({ id: ticketMerges.id })
        .from(ticketMerges)
        .where(and(isNull(ticketMerges.unmergedAt), sql`${ticketMerges.secondaryBefore}->>'groupId' = ${groupId}`, sql`${ticketMerges.id} <> ${record.id}`))
        .limit(1)
    : [];
  const viaAnother = record.primaryId !== primary.id;
  const revert: MergeFieldChange[] = [];
  const fieldsLeft: FieldLeft[] = [];
  for (const change of record.fieldChanges) {
    const reason = sibling
      ? "Other tickets from the same merge are still merged"
      : viaAnother
        ? "Merged through another ticket, so the change wasn't this ticket's"
        : !same(currentValue(primary, change.field), change.new)
          ? "Changed since the merge, left as is"
          : null;
    if (reason) fieldsLeft.push({ field: change.field, label: labelOf(change.field, defs), reason });
    else revert.push(change);
  }
  // A dependent chain goes back together or not at all.
  const leftChains = new Set(fieldsLeft.filter((f) => f.field.startsWith("custom.")).map((f) => chainRootOf(defs, f.field.slice(7))));
  for (const change of [...revert]) {
    if (change.field.startsWith("custom.") && leftChains.has(chainRootOf(defs, change.field.slice(7)))) {
      revert.splice(revert.indexOf(change), 1);
      fieldsLeft.push({ field: change.field, label: labelOf(change.field, defs), reason: "Part of a dropdown chain that changed since the merge" });
    }
  }

  const flattenedBack = (await db.select({ id: ticketMerges.secondaryId }).from(ticketMerges).where(and(eq(ticketMerges.primaryId, secondary.id), isNull(ticketMerges.unmergedAt)))).map((r) => r.id);

  return { secondary, primary, record, moveBack, moveBackFiles, keptOnPrimary, revert, fieldsLeft, removeTags, removeRecipients, removeCollaborators, flattenedBack, defs };
}

function restoredStatus(record: MergeRecord): MergeTicket["status"] {
  const status = (record.secondaryBefore as { status?: string }).status;
  // Merge only takes tickets that aren't closed; anything odd reopens as "open".
  return status && status !== "closed" && (TICKET_STATUSES as readonly string[]).includes(status) ? (status as MergeTicket["status"]) : "open";
}

// ---------------------------------------------------------------------------
// Preview and unmerge
// ---------------------------------------------------------------------------

export async function previewUnmerge(actor: Actor, input: z.input<typeof PreviewUnmergeInput>): Promise<UnmergePreviewDto> {
  const { number } = parseInput(PreviewUnmergeInput, input);
  assertCan(actor, "ticket.unmerge");
  const db = getDb();
  const plan = await planUnmerge(db, actor, number, null);
  const { secondary, primary, record } = plan;
  const people = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, [...plan.removeCollaborators, ...(record.actorId && record.actorType === "user" ? [record.actorId] : [])]));
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? "Someone";
  return {
    number: secondary.number,
    subject: secondary.subject,
    requester: { name: secondary.requesterName, email: secondary.requesterEmail },
    primary: { number: primary.number, subject: primary.subject },
    mergedAt: secondary.mergedAt?.toISOString() ?? null,
    mergedBy: record.actorType === "user" && record.actorId ? nameOf(record.actorId) : null,
    restoresStatus: restoredStatus(record),
    movesBack: { messages: plan.moveBack.length, attachments: plan.moveBackFiles.length },
    keptOnPrimary: plan.keptOnPrimary,
    fieldsReverted: plan.revert.map((c) => ({ field: c.field, label: labelOf(c.field, plan.defs) })),
    fieldsLeft: plan.fieldsLeft,
    tagsRemoved: plan.removeTags,
    recipientsRemoved: plan.removeRecipients,
    collaboratorsRemoved: plan.removeCollaborators.map(nameOf),
    defaultNotice: renderNotice(DEFAULT_UNMERGE_NOTICE, { numbers: [secondary.number], subjects: [secondary.subject], primaryNumber: primary.number }),
  };
}

/** The update() input that reverts the plan's fields and removes its tags. */
function revertInput(plan: UnmergePlan, withStatus: boolean): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  const custom: Record<string, unknown> = {};
  for (const change of plan.revert) {
    if (change.field === "status") {
      if (withStatus) input.status = change.old;
    } else if (change.field === "assignee") input.assigneeId = change.old ?? null;
    else if (change.field === "team") {
      if (change.old) input.teamId = change.old;
    } else if (change.field === "priority") input.priority = change.old;
    else if (change.field === "category") input.category = change.old ?? null;
    else custom[change.field.slice(7)] = change.old ?? null;
  }
  if (Object.keys(custom).length) input.custom = custom;
  if (plan.removeTags.length) input.tags = plan.primary.tags.filter((t) => !plan.removeTags.includes(t.toLowerCase()));
  return input;
}

export async function unmerge(actor: Actor, input: z.input<typeof UnmergeInput>): Promise<UnmergeResult> {
  const data = parseInput(UnmergeInput, input);
  assertCan(actor, "ticket.unmerge");
  const db = getDb();
  return db.transaction(async (tx) => {
    const plan = await planUnmerge(tx, actor, data.number, tx);
    const { secondary, primary, record } = plan;
    assertCan(actor, "ticket.update", { requesterId: primary.requesterId });
    const via = { via: "unmerge", mergeId: record.id };
    const warnings: string[] = [];
    const fieldsLeft = [...plan.fieldsLeft];

    // 1. Messages and their files go back.
    if (plan.moveBack.length) await tx.update(messages).set({ ticketId: secondary.id }).where(inArray(messages.id, plan.moveBack));
    if (plan.moveBackFiles.length) await tx.update(attachments).set({ ticketId: secondary.id }).where(inArray(attachments.id, plan.moveBackFiles));

    // 2. The ticket as it was before the merge.
    const before = record.secondaryBefore as { assigneeId?: string | null; aiState?: string };
    const status = restoredStatus(record);
    const aiState = before.aiState && (AI_STATES as readonly string[]).includes(before.aiState) && before.aiState !== "pending" && before.aiState !== "running"
      ? (before.aiState as MergeTicket["aiState"])
      : secondary.aiState;
    const assigneeId = before.assigneeId !== undefined ? before.assigneeId : secondary.assigneeId;
    await tx.update(tickets).set({ status, aiState, assigneeId, mergedIntoId: null, mergedAt: null }).where(eq(tickets.id, secondary.id));
    await writeTicketEvent(tx, actor, { ticketId: secondary.id, type: "status_changed", field: "status", oldValue: secondary.status, newValue: status, meta: via });
    if (status !== "resolved") await writeTicketEvent(tx, actor, { ticketId: secondary.id, type: "reopened", meta: via });
    if (assigneeId !== secondary.assigneeId) {
      await writeTicketEvent(tx, actor, { ticketId: secondary.id, type: "assigned", field: "assignee", oldValue: secondary.assigneeId, newValue: assigneeId, meta: via });
    }

    // 3. Tickets this merge flattened onto the primary point back here.
    for (const id of plan.flattenedBack) {
      const [moved] = await tx.update(tickets).set({ mergedIntoId: secondary.id }).where(and(eq(tickets.id, id), eq(tickets.mergedIntoId, primary.id))).returning({ id: tickets.id });
      if (!moved) continue;
      await writeTicketEvent(tx, actor, { ticketId: id, type: "field_changed", field: "merged_into", oldValue: primary.number, newValue: secondary.number, meta: via });
      await tx
        .update(ticketLinks)
        .set({ targetId: secondary.id, meta: sql`${ticketLinks.meta} - 'flattenedFrom'` })
        .where(and(eq(ticketLinks.sourceId, id), eq(ticketLinks.targetId, primary.id), eq(ticketLinks.type, "merged_into"), isNull(ticketLinks.removedAt)));
    }

    // 4. The primary: fields back and tags off, through the normal update. A
    // status that can't go back (say, "resolved" now needs a field filled in)
    // stays as it is and is reported, rather than blocking the unmerge.
    const change = revertInput(plan, true);
    if (Object.keys(change).length) {
      try {
        await update(actor, { number: primary.number, ...change }, tx, { eventMeta: via });
      } catch (err) {
        if (!(err instanceof ValidationFailed) || change.status === undefined) throw err;
        const retry = revertInput(plan, false);
        if (Object.keys(retry).length) await update(actor, { number: primary.number, ...retry }, tx, { eventMeta: via });
        fieldsLeft.push({ field: "status", label: "Status", reason: `Couldn't set it back: ${Object.values(err.issues).join(" ") || err.message}` });
      }
    }
    for (const address of plan.removeRecipients) await removeRecipientInTx(tx, actor, primary.id, address, via);
    if (plan.removeCollaborators.length) {
      const gone = await tx
        .delete(ticketCollaborators)
        .where(and(eq(ticketCollaborators.ticketId, primary.id), inArray(ticketCollaborators.userId, plan.removeCollaborators)))
        .returning({ userId: ticketCollaborators.userId });
      const names = await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, plan.removeCollaborators));
      for (const { userId } of gone) {
        await writeTicketEvent(tx, actor, { ticketId: primary.id, type: "collaborator_removed", field: "collaborators", oldValue: userId, meta: { ...via, name: names.find((n) => n.id === userId)?.name ?? null } });
      }
    }

    // 5. The link and the record.
    const links = await tx
      .update(ticketLinks)
      .set({ removedAt: new Date(), removedBy: actor.id })
      .where(and(eq(ticketLinks.sourceId, secondary.id), eq(ticketLinks.targetId, primary.id), eq(ticketLinks.type, "merged_into"), isNull(ticketLinks.removedAt)))
      .returning({ id: ticketLinks.id });
    for (const link of links) {
      await writeTicketEvent(tx, actor, { ticketId: secondary.id, type: "link_removed", meta: { linkId: link.id, type: "merged_into", direction: "outgoing", otherNumber: primary.number } });
      await writeTicketEvent(tx, actor, { ticketId: primary.id, type: "link_removed", meta: { linkId: link.id, type: "merged_into", direction: "incoming", otherNumber: secondary.number } });
    }
    await tx.update(ticketMerges).set({ unmergedAt: new Date(), unmergedByType: actor.type, unmergedBy: actor.id }).where(eq(ticketMerges.id, record.id));

    const summary = { movedBack: plan.moveBack.length, keptOnPrimary: plan.keptOnPrimary.length, fieldsLeft: fieldsLeft.map((f) => f.field) };
    await writeTicketEvent(tx, actor, { ticketId: secondary.id, type: "unmerged", oldValue: primary.number, meta: { ...via, primaryNumber: primary.number, ...summary } });
    await writeTicketEvent(tx, actor, { ticketId: primary.id, type: "unmerged", oldValue: secondary.number, meta: { ...via, secondaryNumber: secondary.number, secondarySubject: secondary.subject, ...summary } });

    // 6. SLA on both. The secondary's pause has been open since the merge, so
    // resuming it adds the merged time to its paused seconds: an agent's
    // mistake doesn't count against its clock.
    await syncSla(tx, actor, secondary.id);
    await syncSla(tx, actor, primary.id);

    // 7. Optional apology to the requester, from their own ticket.
    if (data.notifyRequester) {
      const text = renderNotice(data.noticeText ?? DEFAULT_UNMERGE_NOTICE, { numbers: [secondary.number], subjects: [secondary.subject], primaryNumber: primary.number });
      const sent = await queueNotice(tx, actor, { ticket: secondary, to: { address: secondary.requesterEmail, name: secondary.requesterName }, text, via: "unmerge" });
      if ("skipped" in sent) warnings.push(`No notice sent to ${secondary.requesterEmail}: ${sent.skipped}.`);
    }

    return { number: secondary.number, primaryNumber: primary.number, movedBack: plan.moveBack.length, keptOnPrimary: plan.keptOnPrimary, fieldsLeft, warnings };
  });
}

/** After an unmerge commits: send the queued emails and run workflows for both tickets. */
export async function runUnmergeFollowUps(result: Pick<UnmergeResult, "number" | "primaryNumber">): Promise<void> {
  await runPendingWork(result.number);
  await runPendingWork(result.primaryNumber);
}
