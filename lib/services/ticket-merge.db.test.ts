// Merge and unmerge against a real Postgres (spec 16): a merge moves every
// message and file, writes every event, closes and repoints the secondaries,
// flattens chains and refuses ineligible tickets; two overlapping merges at
// once don't deadlock; unmerge puts back exactly what moved and leaves what
// arrived later.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readOutbox } from "@/lib/adapters/email/capture";
import { userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import {
  actions,
  attachments,
  fieldDefinitions,
  jobs,
  messages,
  notifications,
  runbooks,
  teamMembers,
  teams,
  ticketCollaborators,
  ticketEvents,
  ticketLinks,
  ticketMerges,
  ticketRecipients,
  tickets,
  users,
} from "@/lib/db/schema";
import { Conflict, NotFound, ValidationFailed } from "@/lib/errors";
import { deliverOutboundMessage } from "./messages";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const DEFAULT_TEAM = "00000000-0000-4000-8000-00000000c001";

describe("ticket merge and unmerge", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let tickets_: typeof import("./tickets");
  let mergeSvc: typeof import("./ticket-merge");
  let unmergeSvc: typeof import("./ticket-unmerge");
  let readSvc: typeof import("./ticket-merge-read");
  let kim: Actor;
  let kimId: string;
  let leoId: string;
  let outsider: Actor;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-merge-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.SUPPORT_EMAIL = "help@acme-robotics.example";
    tickets_ = await import("./tickets");
    mergeSvc = await import("./ticket-merge");
    unmergeSvc = await import("./ticket-unmerge");
    readSvc = await import("./ticket-merge-read");
    db = (await import("@/lib/db/client")).getDb();

    const [k, l, o] = await db
      .insert(users)
      .values([
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
        { email: "leo@acme-robotics.example", name: "Leo Agent", role: "agent" },
        { email: "oz@acme-robotics.example", name: "Oz Outsider", role: "agent" },
      ])
      .returning();
    kimId = k.id;
    leoId = l.id;
    await db.insert(teamMembers).values([
      { teamId: DEFAULT_TEAM, userId: k.id },
      { teamId: DEFAULT_TEAM, userId: l.id },
    ]);
    // Oz works in another department and can't see Service Desk tickets.
    const [other] = await db.insert(teams).values({ name: "Facilities" }).returning();
    await db.insert(teamMembers).values({ teamId: other.id, userId: o.id });
    kim = userActor({ id: k.id, role: "agent" });
    outsider = userActor({ id: o.id, role: "agent" });

    await db.insert(fieldDefinitions).values([
      { key: "make", label: "Make", type: "dropdown", options: [{ value: "toyota", label: "Toyota" }, { value: "honda", label: "Honda" }] },
      {
        key: "model",
        label: "Model",
        type: "dropdown",
        dependsOn: "make",
        options: [
          { value: "corolla", label: "Corolla", parent: "toyota" },
          { value: "civic", label: "Civic", parent: "honda" },
        ],
      },
      { key: "apps", label: "Apps", type: "multiselect", options: [{ value: "outlook", label: "Outlook" }, { value: "teams", label: "Teams" }] },
    ]);
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  let counter = 0;
  /** A ticket with its first message, plus an emailed reply carrying a Message-ID and an inline image. */
  async function newTicket(subject: string, requesterEmail: string, extra: Partial<typeof tickets.$inferInsert> = {}) {
    const t = await tickets_.create(kim, { subject, bodyText: "First message", requesterEmail, requesterName: requesterEmail.split("@")[0] });
    const [row] = await db.select().from(tickets).where(eq(tickets.number, t.number));
    if (Object.keys(extra).length) await db.update(tickets).set(extra).where(eq(tickets.id, row.id));
    counter += 1;
    const [msg] = await db
      .insert(messages)
      .values({
        ticketId: row.id,
        direction: "in",
        visibility: "public",
        authorType: "requester",
        authorId: row.requesterId,
        fromAddress: requesterEmail,
        bodyText: "More details",
        emailMessageId: `<in-${counter}-${randomUUID()}@mail.example>`,
      })
      .returning();
    const [file] = await db
      .insert(attachments)
      .values({ messageId: msg.id, ticketId: row.id, filename: "shot.png", contentType: "image/png", size: 10, blobKey: `k/${randomUUID()}`, inline: true, contentId: `img${counter}@mail` })
      .returning();
    return { number: t.number, id: row.id, requesterId: row.requesterId, messageId: msg.id, emailMessageId: msg.emailMessageId!, fileId: file.id };
  }

  const ticketRow = async (id: string) => (await db.select().from(tickets).where(eq(tickets.id, id)))[0];
  const eventsOf = async (id: string) => db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, id));
  const messageIdsOn = async (id: string) => (await db.select({ id: messages.id }).from(messages).where(eq(messages.ticketId, id))).map((m) => m.id);

  it("previews defaults, counts, warnings and the notice texts", async () => {
    const a = await newTicket("Printer offline", "ann@acme-robotics.example");
    const b = await newTicket("Printer still offline", "bob@acme-robotics.example", { priority: "urgent", custom: { make: "honda", model: "civic" } });
    const preview = await mergeSvc.previewMerge(kim, { primaryNumber: a.number, secondaryNumbers: [b.number] });
    expect(preview.primary.number).toBe(a.number);
    expect(preview.secondaries[0]).toMatchObject({ number: b.number, messageCount: 2, attachmentCount: 1 });
    expect(preview.rows.find((r) => r.field === "priority")).toMatchObject({ defaultNumber: b.number, defaultDisplay: "Urgent" });
    expect(preview.rows.find((r) => r.field === "custom.make")).toMatchObject({ label: "Make › Model", defaultDisplay: "Honda › Civic" });
    expect(preview.requestersDiffer).toBe(true);
    expect(preview.recipientsToAdd).toEqual(["bob@acme-robotics.example"]);
    expect(preview.notices.secondary.recipients[0].text).toBe(`Your request #${b.number} "Printer still offline" is now tracked as #${a.number}. Reply to this email to add anything.`);
    expect(preview.blockers).toEqual([]);
    expect(preview.defaultNote).toBe(`Merged #${b.number} into this ticket.`);
  });

  it("merges: moves messages and files, closes the secondary, writes every event and the record", async () => {
    const a = await newTicket("VPN drops", "ann@acme-robotics.example", { tags: ["vpn"], assigneeId: leoId });
    const b = await newTicket("VPN keeps dropping", "bob@acme-robotics.example", { tags: ["laptop"], priority: "high", custom: { apps: ["teams"] } });
    await db.update(tickets).set({ custom: { apps: ["outlook"] } }).where(eq(tickets.id, a.id));
    await db.insert(ticketCollaborators).values({ ticketId: b.id, userId: kimId });
    await db.insert(ticketRecipients).values({ ticketId: b.id, address: "cc@acme-robotics.example", reason: "agent" });
    const [proposal] = await db.insert(actions).values({ ticketId: b.id, type: "send_kb_article", proposedBy: "ai" }).returning();
    const bMessages = await messageIdsOn(b.id);

    const result = await mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [b.number] });
    expect(result).toMatchObject({ primaryNumber: a.number, merged: [{ number: b.number, movedMessages: 2 }] });

    // Messages and files moved, inline image included.
    expect(await messageIdsOn(b.id)).toEqual([]);
    expect(await messageIdsOn(a.id)).toEqual(expect.arrayContaining(bMessages));
    const [file] = await db.select().from(attachments).where(eq(attachments.id, b.fileId));
    expect(file.ticketId).toBe(a.id);

    // The secondary is closed and points at the primary.
    const secondary = await ticketRow(b.id);
    expect(secondary).toMatchObject({ status: "closed", mergedIntoId: a.id, resolvedAt: null });
    expect(secondary.slaPausedAt).not.toBeNull();

    // Fields: highest priority, multiselect union, tags union.
    const primary = await ticketRow(a.id);
    expect(primary.priority).toBe("high");
    expect(primary.custom.apps).toEqual(["outlook", "teams"]);
    expect(primary.tags).toEqual(["vpn", "laptop"]);

    // People: collaborator and recipients joined.
    const collaborators = await db.select().from(ticketCollaborators).where(eq(ticketCollaborators.ticketId, a.id));
    expect(collaborators.map((c) => c.userId)).toContain(kimId);
    const recipients = await db.select().from(ticketRecipients).where(eq(ticketRecipients.ticketId, a.id));
    expect(recipients.map((r) => r.address).sort()).toEqual(["bob@acme-robotics.example", "cc@acme-robotics.example"]);

    // Events on both tickets.
    const bEvents = await eventsOf(b.id);
    expect(bEvents.map((e) => e.type)).toEqual(expect.arrayContaining(["status_changed", "merged_into", "sla_paused", "link_added"]));
    const aEvents = await eventsOf(a.id);
    const mergedEvent = aEvents.find((e) => e.type === "merged")!;
    expect(mergedEvent.meta).toMatchObject({ secondaryNumber: b.number, movedMessages: 2, movedAttachments: 1, via: "merge" });
    const priorityEvent = aEvents.find((e) => e.type === "field_changed" && e.field === "priority")!;
    expect(priorityEvent.meta).toMatchObject({ via: "merge" });
    expect(aEvents.filter((e) => e.type === "tag_added").map((e) => e.newValue)).toEqual(["laptop"]);

    // The record that makes unmerge possible.
    const [record] = await db.select().from(ticketMerges).where(eq(ticketMerges.secondaryId, b.id));
    expect(record.movedMessageIds.sort()).toEqual([...bMessages].sort());
    expect(record.movedAttachmentIds).toEqual([b.fileId]);
    expect(record.addedTags).toEqual(["laptop"]);
    expect(record.addedCollaborators).toEqual([kimId]);
    expect(record.fieldChanges.map((c) => c.field).sort()).toEqual(["custom.apps", "priority"]);

    // A merged_into link, the default internal note, the notice to Bob.
    const [link] = await db.select().from(ticketLinks).where(and(eq(ticketLinks.sourceId, b.id), eq(ticketLinks.type, "merged_into")));
    expect(link.targetId).toBe(a.id);
    const out = await db.select().from(messages).where(and(eq(messages.ticketId, a.id), eq(messages.direction, "out")));
    expect(out.find((m) => m.visibility === "internal")?.bodyText).toBe(`Merged #${b.number} into this ticket.`);
    const notice = out.find((m) => m.visibility === "public")!;
    expect(notice.to).toEqual([{ address: "bob@acme-robotics.example", name: "bob" }]);
    expect(notice.inReplyTo).toBe(b.emailMessageId);
    expect(record.notificationMessageIds).toEqual([notice.id]);
    const [sendJob] = await db.select().from(jobs).where(eq(jobs.idempotencyKey, `email.send:${notice.id}`));
    expect(sendJob).toBeDefined();
    // It goes to Bob alone, in his own thread, from the primary.
    const before = (await readOutbox()).length;
    await deliverOutboundMessage(notice.id);
    const [sent] = (await readOutbox()).slice(before);
    expect(sent.to).toEqual([{ address: "bob@acme-robotics.example", name: "bob" }]);
    expect(sent.cc ?? []).toEqual([]);
    expect(sent.inReplyTo).toBe(b.emailMessageId);
    expect(sent.subject).toContain(`[#${a.number}]`);

    // Suggestions on the secondary are rejected; workflows and the assignee's email are queued.
    const [rejected] = await db.select().from(actions).where(eq(actions.id, proposal.id));
    expect(rejected).toMatchObject({ status: "rejected", result: { reason: "merged", into: a.number } });
    const [workflowJob] = await db.select().from(jobs).where(eq(jobs.idempotencyKey, `workflows:merge:${result.groupId}`));
    expect(workflowJob.payload).toMatchObject({ trigger: "ticket.merged", merge: { secondaryNumbers: [b.number], count: 1 } });
    const told = await db.select().from(notifications).where(and(eq(notifications.ticketId, a.id), eq(notifications.type, "ticket_merged")));
    expect(told).toHaveLength(1);
    expect(told[0].userId).toBe(leoId);

    // The banner and the "from #b" labels.
    expect(await readSvc.mergeStatus(kim, { number: b.number })).toMatchObject({ merged: true, mergedInto: { number: a.number }, mergedBy: "Kim Agent", canUnmerge: true });
    const origins = await readSvc.messageOrigins(kim, { number: a.number });
    for (const id of bMessages) expect(origins[id]).toBe(b.number);

    // The merged ticket is read-only: changes and notes go to the primary.
    await expect(tickets_.update(kim, { number: b.number, priority: "low" })).rejects.toBeInstanceOf(Conflict);
    await expect(tickets_.addNote(kim, { number: b.number, bodyText: "late note" })).rejects.toBeInstanceOf(Conflict);
  });

  it("doesn't tell a requester who was never emailed (there's no thread to land in)", async () => {
    const a = await newTicket("Phone", "ann@acme-robotics.example");
    const quiet = await tickets_.create(kim, { subject: "Phone too", bodyText: "Opened by an agent", requesterEmail: "dee@acme-robotics.example" });
    const result = await mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [quiet.number] });
    expect(result.warnings).toEqual([`No notice sent to dee@acme-robotics.example: #${quiet.number} was never emailed.`]);
    const notices = await db.select().from(messages).where(and(eq(messages.ticketId, a.id), eq(messages.visibility, "public"), eq(messages.direction, "out")));
    expect(notices).toEqual([]);
  });

  it("keeps the dependent dropdown chain from one ticket", async () => {
    const a = await newTicket("Car", "ann@acme-robotics.example", { custom: { make: "toyota" } });
    const b = await newTicket("Car again", "ann@acme-robotics.example", { custom: { make: "honda", model: "civic" } });
    await mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [b.number], notifySecondary: false });
    expect((await ticketRow(a.id)).custom).toMatchObject({ make: "toyota" });
    expect((await ticketRow(a.id)).custom.model).toBeUndefined();

    const c = await newTicket("Car 3", "ann@acme-robotics.example", { custom: { make: "toyota", model: "corolla" } });
    const d = await newTicket("Car 4", "ann@acme-robotics.example", { custom: { make: "honda" } });
    await mergeSvc.merge(kim, { primaryNumber: c.number, secondaryNumbers: [d.number], fieldChoices: { "custom.model": d.number } });
    const custom = (await ticketRow(c.id)).custom;
    expect(custom.make).toBe("honda");
    expect(custom.model).toBeUndefined();
  });

  it("reopens a resolved primary when an open ticket merges into it", async () => {
    const a = await newTicket("Resolved one", "ann@acme-robotics.example", { status: "resolved", resolvedAt: new Date() });
    const b = await newTicket("Still open", "ann@acme-robotics.example");
    await mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [b.number] });
    expect((await ticketRow(a.id)).status).toBe("open");
    expect((await eventsOf(a.id)).some((e) => e.type === "reopened")).toBe(true);
  });

  it("refuses ineligible tickets with Conflict and unknown or hidden ones with NotFound", async () => {
    const a = await newTicket("Primary", "ann@acme-robotics.example");
    const closed = await newTicket("Closed", "ann@acme-robotics.example", { status: "closed" });
    await expect(mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [closed.number] })).rejects.toThrow(Conflict);
    await expect(mergeSvc.merge(kim, { primaryNumber: closed.number, secondaryNumbers: [a.number] })).rejects.toThrow(/closed/);

    const runbook = await newTicket("Runbook task", "ann@acme-robotics.example");
    const [rb] = await db
      .insert(runbooks)
      .values({ ticketId: runbook.id, kind: "onboarding", subject: { name: "New Starter" }, anchorDate: "2027-01-04" })
      .returning();
    await db.update(tickets).set({ runbookId: rb.id, taskKey: "laptop" }).where(eq(tickets.id, runbook.id));
    await expect(mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [runbook.number] })).rejects.toThrow(/runbook/);

    const confidential = await newTicket("Secret", "ann@acme-robotics.example", { confidential: true, assigneeId: kimId });
    await expect(mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [confidential.number] })).rejects.toThrow(/confidential/);

    const sending = await newTicket("Reply in flight", "ann@acme-robotics.example");
    await tickets_.reply(kim, { number: sending.number, bodyText: "On it" });
    await expect(mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [sending.number] })).rejects.toThrow(`A reply on #${sending.number} is still sending`);

    await expect(mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [a.number] })).rejects.toThrow(ValidationFailed);
    await expect(mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [999_999] })).rejects.toThrow(NotFound);
    const b = await newTicket("Theirs", "ann@acme-robotics.example");
    await expect(mergeSvc.merge(outsider, { primaryNumber: a.number, secondaryNumbers: [b.number] })).rejects.toThrow(NotFound);
    await expect(mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [b.number], fieldChoices: { priority: b.number } })).rejects.toThrow(ValidationFailed);

    // Nothing was written by the refused merges.
    expect((await ticketRow(b.id)).mergedIntoId).toBeNull();
    expect(await db.select().from(ticketMerges).where(eq(ticketMerges.primaryId, a.id))).toEqual([]);

    // The preview shows the same reasons as blockers instead of throwing.
    const preview = await mergeSvc.previewMerge(kim, { primaryNumber: a.number, secondaryNumbers: [closed.number, runbook.number] });
    expect(preview.blockers).toHaveLength(2);
  });

  it("redirects a merged primary and flattens chains to one hop", async () => {
    const a = await newTicket("A", "ann@acme-robotics.example");
    const b = await newTicket("B", "ann@acme-robotics.example");
    const c = await newTicket("C", "ann@acme-robotics.example");
    const d = await newTicket("D", "ann@acme-robotics.example");
    // a -> b, then b -> c: a now points straight at c.
    await mergeSvc.merge(kim, { primaryNumber: b.number, secondaryNumbers: [a.number] });
    await mergeSvc.merge(kim, { primaryNumber: c.number, secondaryNumbers: [b.number] });
    expect((await ticketRow(a.id)).mergedIntoId).toBe(c.id);
    expect((await ticketRow(b.id)).mergedIntoId).toBe(c.id);
    const [aLink] = await db.select().from(ticketLinks).where(and(eq(ticketLinks.sourceId, a.id), eq(ticketLinks.type, "merged_into")));
    expect(aLink.targetId).toBe(c.id);
    expect(aLink.meta).toMatchObject({ flattenedFrom: b.number });
    // Every message of a and b is on c now.
    expect(await messageIdsOn(a.id)).toEqual([]);

    // Picking the merged b as primary merges into c, and says so.
    const preview = await mergeSvc.previewMerge(kim, { primaryNumber: b.number, secondaryNumbers: [d.number] });
    expect(preview.primary.number).toBe(c.number);
    expect(preview.redirectedFrom).toBe(b.number);
    const result = await mergeSvc.merge(kim, { primaryNumber: b.number, secondaryNumbers: [d.number] });
    expect(result.primaryNumber).toBe(c.number);
    expect(result.warnings[0]).toMatch(/merged into/);

    // Unmerging b puts a back under b (its messages went back with b).
    await unmergeSvc.unmerge(kim, { number: b.number });
    expect((await ticketRow(a.id)).mergedIntoId).toBe(b.id);
    expect((await ticketRow(b.id)).mergedIntoId).toBeNull();
  });

  it("two overlapping merges at once don't deadlock: one wins, the other gets Conflict", async () => {
    const a = await newTicket("One", "ann@acme-robotics.example");
    const b = await newTicket("Two", "ann@acme-robotics.example");
    const c = await newTicket("Three", "ann@acme-robotics.example");
    const d = await newTicket("Four", "ann@acme-robotics.example");
    const results = await Promise.allSettled([
      mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [b.number, c.number] }),
      mergeSvc.merge(kim, { primaryNumber: d.number, secondaryNumbers: [c.number, b.number] }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(Conflict);
    // Each secondary is merged exactly once.
    const records = await db.select().from(ticketMerges).where(sql`${ticketMerges.secondaryId} in (${b.id}::uuid, ${c.id}::uuid)`);
    expect(records).toHaveLength(2);
    expect(new Set(records.map((r) => r.primaryId)).size).toBe(1);
  });

  it("carries out an approved suggestion and marks it executed", async () => {
    const a = await newTicket("Older", "ann@acme-robotics.example");
    const b = await newTicket("Newer", "ann@acme-robotics.example");
    const [action] = await db
      .insert(actions)
      .values({ ticketId: b.id, type: "merge_tickets", proposedBy: "ai", payload: { primaryNumber: a.number, secondaryNumbers: [b.number] } })
      .returning();
    await mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [b.number], actionId: action.id });
    const [after] = await db.select().from(actions).where(eq(actions.id, action.id));
    expect(after).toMatchObject({ status: "executed", approvedBy: kimId });
    const [record] = await db.select().from(ticketMerges).where(eq(ticketMerges.secondaryId, b.id));
    expect(record.actionId).toBe(action.id);
    // A second approval of the same suggestion is refused.
    const c = await newTicket("Another", "ann@acme-robotics.example");
    await expect(mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [c.number], actionId: action.id })).rejects.toThrow(Conflict);
  });

  it("unmerges: puts back exactly what moved, keeps later messages, reverts untouched fields", async () => {
    const a = await newTicket("Laptop slow", "ann@acme-robotics.example", { tags: ["hw"] });
    const b = await newTicket("Laptop very slow", "bob@acme-robotics.example", { tags: ["perf"], priority: "urgent", category: "Hardware", status: "pending" });
    await db.insert(ticketCollaborators).values({ ticketId: b.id, userId: leoId });
    const bMessages = await messageIdsOn(b.id);
    const aBefore = await ticketRow(a.id);
    await mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [b.number] });

    // After the merge: Bob writes on the primary, an agent changes the category.
    const [late] = await db
      .insert(messages)
      .values({ ticketId: a.id, direction: "in", visibility: "public", authorType: "requester", authorId: b.requesterId, fromAddress: "bob@acme-robotics.example", bodyText: "Any news?" })
      .returning();
    await tickets_.update(kim, { number: a.number, category: "Laptops" });
    // Pretend the merge happened an hour ago, so the paused time is visible.
    await db.execute(sql`update ticket_events set created_at = created_at - interval '1 hour' where ticket_id = ${b.id}::uuid and type = 'sla_paused'`);
    await db.update(tickets).set({ mergedAt: sql`now() - interval '1 hour'` }).where(eq(tickets.id, b.id));
    const pausedBefore = (await ticketRow(b.id)).slaPausedSeconds;

    const preview = await unmergeSvc.previewUnmerge(kim, { number: b.number });
    expect(preview).toMatchObject({ primary: { number: a.number }, restoresStatus: "pending", movesBack: { messages: 2, attachments: 1 } });
    expect(preview.keptOnPrimary.map((m) => m.id)).toEqual([late.id]);
    expect(preview.fieldsLeft).toEqual([{ field: "category", label: "Category", reason: "Changed since the merge, left as is" }]);
    expect(preview.fieldsReverted.map((f) => f.field)).toEqual(["priority"]);
    expect(preview.tagsRemoved).toEqual(["perf"]);
    expect(preview.recipientsRemoved).toEqual([]); // Bob wrote on the primary since: he stays.
    expect(preview.collaboratorsRemoved).toEqual(["Leo Agent"]);

    const result = await unmergeSvc.unmerge(kim, { number: b.number, notifyRequester: true });
    expect(result).toMatchObject({ number: b.number, primaryNumber: a.number, movedBack: 2, warnings: [] });

    // Exactly the moved messages are back; the late one stays.
    for (const id of bMessages) expect((await db.select().from(messages).where(eq(messages.id, id)))[0].ticketId).toBe(b.id);
    expect((await db.select().from(messages).where(eq(messages.id, late.id)))[0].ticketId).toBe(a.id);
    expect((await db.select().from(attachments).where(eq(attachments.id, b.fileId)))[0].ticketId).toBe(b.id);

    // The secondary is itself again, with the merged hour counted as paused.
    const secondary = await ticketRow(b.id);
    expect(secondary).toMatchObject({ status: "pending", mergedIntoId: null, mergedAt: null });
    expect(secondary.slaPausedSeconds - pausedBefore).toBe(0); // still pending: the pause carries on
    const primary = await ticketRow(a.id);
    expect(primary.priority).toBe(aBefore.priority);
    expect(primary.category).toBe("Laptops");
    expect(primary.tags).toEqual(["hw"]);
    expect((await db.select().from(ticketCollaborators).where(eq(ticketCollaborators.ticketId, a.id))).map((c) => c.userId)).not.toContain(leoId);

    // Events, link and record.
    expect((await eventsOf(b.id)).filter((e) => e.type === "unmerged")).toHaveLength(1);
    expect((await eventsOf(a.id)).filter((e) => e.type === "unmerged")).toHaveLength(1);
    const [link] = await db.select().from(ticketLinks).where(and(eq(ticketLinks.sourceId, b.id), eq(ticketLinks.type, "merged_into")));
    expect(link.removedAt).not.toBeNull();
    const [record] = await db.select().from(ticketMerges).where(eq(ticketMerges.secondaryId, b.id));
    expect(record.unmergedAt).not.toBeNull();
    // The apology went out from the secondary.
    const apology = await db.select().from(messages).where(and(eq(messages.ticketId, b.id), eq(messages.direction, "out"), eq(messages.visibility, "public")));
    expect(apology[0].bodyText).toMatch(/back on its own ticket/);

    // And it can be merged again, once the apology has gone out.
    await db.update(jobs).set({ status: "done" }).where(eq(jobs.type, "email.send"));
    await expect(mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [b.number], notifySecondary: false })).resolves.toBeDefined();
  });

  it("counts the merged time as paused when an open ticket is unmerged", async () => {
    const a = await newTicket("Disk full", "ann@acme-robotics.example");
    const b = await newTicket("Disk full again", "ann@acme-robotics.example");
    await mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [b.number] });
    await db.execute(sql`update ticket_events set created_at = created_at - interval '1 hour' where ticket_id = ${b.id}::uuid and type = 'sla_paused'`);
    await unmergeSvc.unmerge(kim, { number: b.number });
    const secondary = await ticketRow(b.id);
    expect(secondary.status).toBe("new");
    expect(secondary.slaPausedAt).toBeNull();
    expect(secondary.slaPausedSeconds).toBeGreaterThanOrEqual(3600);
    expect((await eventsOf(b.id)).some((e) => e.type === "sla_resumed")).toBe(true);
  });

  it("leaves fields while another ticket from the same merge is still merged", async () => {
    const a = await newTicket("Base", "ann@acme-robotics.example");
    const b = await newTicket("Urgent dup", "ann@acme-robotics.example", { priority: "urgent" });
    const c = await newTicket("Other dup", "ann@acme-robotics.example");
    await mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [b.number, c.number] });
    const first = await unmergeSvc.unmerge(kim, { number: c.number });
    expect(first.fieldsLeft.map((f) => f.field)).toEqual(["priority"]);
    expect((await ticketRow(a.id)).priority).toBe("urgent");
    const second = await unmergeSvc.unmerge(kim, { number: b.number });
    expect(second.fieldsLeft).toEqual([]);
    expect((await ticketRow(a.id)).priority).toBe("normal");
  });

  it("refuses to unmerge a ticket that isn't merged, or for someone who can't see both", async () => {
    const a = await newTicket("Plain", "ann@acme-robotics.example");
    await expect(unmergeSvc.unmerge(kim, { number: a.number })).rejects.toThrow(Conflict);
    const b = await newTicket("Dup", "ann@acme-robotics.example");
    await mergeSvc.merge(kim, { primaryNumber: a.number, secondaryNumbers: [b.number] });
    await expect(unmergeSvc.unmerge(outsider, { number: b.number })).rejects.toThrow(NotFound);
  });
});
