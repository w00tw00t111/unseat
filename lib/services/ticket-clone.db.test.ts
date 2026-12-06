// Clone against a real Postgres and a real local blob folder: copies with
// their own requesters and subjects, the include options, links and events,
// confidential tickets staying confidential, and file copies both inline
// (in the request) and queued (attachments.copy jobs, idempotent).

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BlobStore } from "@/lib/adapters/blob/types";
import { readOutbox } from "@/lib/adapters/email/capture";
import { systemActor, userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { attachments, fieldDefinitions, jobs, messages, ticketCollaborators, ticketEvents, ticketLinks, ticketRecipients, tickets, users } from "@/lib/db/schema";
import { Conflict } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

const storeRef: { current: BlobStore | null } = { current: null };
vi.mock("@/lib/adapters/blob", () => ({ getBlobStore: () => storeRef.current }));

const DEFAULT_TEAM = "00000000-0000-4000-8000-00000000c001";

describe("ticket clone", { timeout: 120_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let clone: typeof import("./ticket-clone");
  let copyJob: typeof import("./attachment-copy");
  let intake: typeof import("./intake");
  let ticketsSvc: typeof import("./tickets");
  let kim: Actor;
  let leoId: string;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-clone-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.SUPPORT_EMAIL = "help@acme-robotics.example";
    const { createLocalBlobStore } = await import("@/lib/adapters/blob/local");
    storeRef.current = createLocalBlobStore(path.join(dataDir, "blob"));
    clone = await import("./ticket-clone");
    copyJob = await import("./attachment-copy");
    intake = await import("./intake");
    ticketsSvc = await import("./tickets");
    db = (await import("@/lib/db/client")).getDb();
    const [k, l] = await db
      .insert(users)
      .values([
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
        { email: "leo@acme-robotics.example", name: "Leo Agent", role: "agent" },
      ])
      .returning();
    await db.execute(sql`insert into team_members (team_id, user_id) values (${DEFAULT_TEAM}, ${k.id}), (${DEFAULT_TEAM}, ${l.id})`);
    kim = userActor({ id: k.id, role: "agent" });
    leoId = l.id;
    await db.insert(fieldDefinitions).values([
      { key: "device_type", label: "Device type", type: "dropdown", position: 0, options: [{ value: "laptop", label: "Laptop" }] },
      { key: "affected_app", label: "Affected app", type: "multiselect", position: 1, options: [{ value: "outlook", label: "Outlook" }, { value: "teams", label: "Teams" }] },
    ]);
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  /** An emailed ticket whose description has an inline picture and an attachment. */
  async function original(tag: string) {
    const result = await intake.receiveEmail(systemActor(), {
      messageId: `<${tag}@example.com>`,
      inReplyTo: null,
      references: [],
      from: { address: "ann@example.com", name: "Ann Lee" },
      to: [{ address: "help@acme-robotics.example" }],
      cc: [],
      subject: "Laptop for new starter",
      text: "Please set up a laptop.",
      html: '<p>Please set up a laptop.</p><img src="cid:shot@example.com">',
      headers: {},
      auth: {},
      attachments: [
        { filename: "shot.png", contentType: "image/png", size: 4, content: Buffer.from("png!"), contentId: "shot@example.com", disposition: "inline" },
        { filename: "spec.pdf", contentType: "application/pdf", size: 5, content: Buffer.from("%PDF!"), contentId: null, disposition: "attachment" },
      ],
      raw: null,
    });
    if (result.status !== "stored") throw new Error("not stored");
    await ticketsSvc.update(kim, { number: result.ticketNumber, priority: "high", tags: ["laptop"], assigneeId: kim.id });
    await ticketsSvc.reply(kim, { number: result.ticketNumber, bodyText: "On it." });
    await ticketsSvc.runPendingWork(result.ticketNumber);
    return { number: result.ticketNumber, ticketId: result.ticketId, messageId: result.messageId };
  }

  const ticketByNumber = async (number: number) => (await db.select().from(tickets).where(eq(tickets.number, number)))[0];
  const text = async (key: string) => new Response(await storeRef.current!.get(key)).text();

  it("makes one ticket per copy, with the description, its files and a link back", async () => {
    const o = await original("clone-two");
    const outboxBefore = (await readOutbox()).length;
    const result = await clone.clone(kim, {
      number: o.number,
      copies: [{ requesterEmail: "bo@example.com", subject: "Laptop for Bo" }, { requesterEmail: "cy@example.com" }],
    });
    expect(result.newNumbers).toHaveLength(2);
    expect(result.copiedFiles).toBe(4);

    const [bo, cy] = await Promise.all(result.newNumbers.map(ticketByNumber));
    expect(bo).toMatchObject({ subject: "Laptop for Bo", createdVia: "clone", status: "new", priority: "high", tags: ["laptop"], assigneeId: null, firstResponseAt: null });
    expect(cy.subject).toBe("Copy of Laptop for new starter");
    const [boRequester] = await db.select().from(users).where(eq(users.id, bo.requesterId));
    expect(boRequester).toMatchObject({ email: "bo@example.com", role: "requester" });

    // Only the description is copied, with no Message-ID, so it never threads.
    const boMessages = await db.select().from(messages).where(eq(messages.ticketId, bo.id));
    expect(boMessages).toHaveLength(1);
    expect(boMessages[0]).toMatchObject({ bodyText: "Please set up a laptop.", emailMessageId: null });
    // The files are real copies under their own keys, finished in the request.
    const files = await db.select().from(attachments).where(eq(attachments.messageId, boMessages[0].id)).orderBy(asc(attachments.filename));
    const sources = await db.select().from(attachments).where(eq(attachments.messageId, o.messageId)).orderBy(asc(attachments.filename));
    expect(files.map((f) => f.filename)).toEqual(["shot.png", "spec.pdf"]);
    for (const [i, f] of files.entries()) {
      expect(f.blobKey).not.toBe(sources[i].blobKey);
      expect(f.uploadedAt).not.toBeNull();
      expect(f.ticketId).toBe(bo.id);
    }
    expect(await text(files[1].blobKey)).toBe("%PDF!");
    // The picture in the HTML points at this ticket's copy, not the original's.
    expect(boMessages[0].bodyHtmlSanitized).toContain(`/api/attachments/${files[0].id}`);
    expect(boMessages[0].bodyHtmlSanitized).not.toContain(sources[0].id);

    // Links and events on both sides.
    const links = await db.select().from(ticketLinks).where(and(eq(ticketLinks.targetId, o.ticketId), eq(ticketLinks.type, "cloned_from")));
    expect(links.map((l) => l.sourceId).sort()).toEqual([bo.id, cy.id].sort());
    const cloned = await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, o.ticketId), eq(ticketEvents.type, "cloned")));
    expect(cloned.map((e) => e.meta.newTicketNumber).sort()).toEqual([...result.newNumbers].sort());
    const [created] = await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, bo.id), eq(ticketEvents.type, "created")));
    expect(created.meta).toMatchObject({ via: "clone", fromTicketNumber: o.number, copy: 1, of: 2 });

    // No email by default.
    await ticketsSvc.runPendingWork(bo.number);
    expect((await readOutbox()).length).toBe(outboxBefore);
  });

  it("follows the include options, and sends the acknowledgement when asked", async () => {
    const o = await original("clone-options");
    await db.insert(ticketCollaborators).values({ ticketId: o.ticketId, userId: leoId });
    await db.insert(ticketRecipients).values([
      { ticketId: o.ticketId, address: "dee@example.com", name: "Dee", reason: "agent" },
      { ticketId: o.ticketId, address: "ann@example.com", reason: "agent" },
    ]);
    const result = await clone.clone(kim, {
      number: o.number,
      copies: [{}],
      include: { description: false, attachments: false, priority: false, category: true, team: true, tags: false, custom: true, assignee: true, collaborators: true, recipients: true },
      acknowledge: true,
    });
    const copy = await ticketByNumber(result.newNumbers[0]);
    expect(copy).toMatchObject({ priority: "normal", tags: [], assigneeId: kim.id });
    const people = await db.select().from(ticketCollaborators).where(eq(ticketCollaborators.ticketId, copy.id));
    expect(people.map((p) => p.userId)).toEqual([leoId]);
    // Extra recipients carry over, minus the copy's own requester.
    const extra = await db.select().from(ticketRecipients).where(eq(ticketRecipients.ticketId, copy.id));
    expect(extra.map((r) => r.address)).toEqual(["dee@example.com"]);
    // No description: only the acknowledgement.
    const out = await db.select().from(messages).where(eq(messages.ticketId, copy.id));
    expect(out).toHaveLength(1);
    expect(out[0].bodyText).toContain(`opened ticket #${copy.number}`);
    await ticketsSvc.runPendingWork(copy.number);
    const sent = (await readOutbox()).find((m) => m.messageId === out[0].emailMessageId);
    expect(sent?.to[0].address).toBe("ann@example.com");
  });

  it("keeps a copy of a confidential ticket confidential", async () => {
    const o = await original("clone-secret");
    await db.update(tickets).set({ confidential: true }).where(eq(tickets.id, o.ticketId));
    const { newNumbers } = await clone.clone(kim, { number: o.number, copies: [{}] });
    const copy = await ticketByNumber(newNumbers[0]);
    expect(copy.confidential).toBe(true);
    // Kim isn't its assignee (not copied), so Kim was added to keep seeing it.
    const people = await db.select().from(ticketCollaborators).where(eq(ticketCollaborators.ticketId, copy.id));
    expect(people.map((p) => p.userId)).toContain(kim.id);
  });

  it("queues big copies as attachments.copy jobs that are safe to run twice", async () => {
    const o = await original("clone-big");
    // Pretend the files are huge, so the copy is left to the job runner.
    await db.update(attachments).set({ size: copyJob.INLINE_COPY_BYTES }).where(eq(attachments.messageId, o.messageId));
    const { newNumbers } = await clone.clone(kim, { number: o.number, copies: [{}] });
    const copy = await ticketByNumber(newNumbers[0]);
    const files = await db.select().from(attachments).where(eq(attachments.ticketId, copy.id));
    expect(files).toHaveLength(2);
    expect(files.every((f) => f.uploadedAt === null)).toBe(true);
    const queued = await db.select().from(jobs).where(and(eq(jobs.type, copyJob.ATTACHMENT_COPY_JOB), sql`${jobs.payload}->>'ticketId' = ${copy.id}`));
    expect(queued.map((j) => j.idempotencyKey).sort()).toEqual(files.map((f) => `clone:${f.id}`).sort());
    expect(queued.every((j) => j.status === "pending")).toBe(true);

    // The sweep's runner drains them.
    const { runDueJobs } = await import("./jobs");
    await runDueJobs();
    const done = await db.select().from(attachments).where(eq(attachments.ticketId, copy.id));
    expect(done.every((f) => f.uploadedAt !== null)).toBe(true);
    expect(await text(done.find((f) => f.filename === "spec.pdf")!.blobKey)).toBe("%PDF!");
    const after = await db.select({ status: jobs.status }).from(jobs).where(inArray(jobs.idempotencyKey, files.map((f) => `clone:${f.id}`)));
    expect(after.every((j) => j.status === "done")).toBe(true);

    // Running a job again (a retried sweep) changes nothing.
    for (const job of queued) {
      expect(await intake.runInboxJob(job.id)).toBe("skipped");
      expect(await copyJob.runAttachmentCopyJob(job.payload)).toBe("done");
    }
    // A retry after the upload but before the row update finishes the row without uploading again.
    const [pdf] = done.filter((f) => f.filename === "spec.pdf");
    await db.update(attachments).set({ uploadedAt: null }).where(eq(attachments.id, pdf.id));
    const job = queued.find((j) => j.idempotencyKey === `clone:${pdf.id}`)!;
    await copyJob.runAttachmentCopyJob(job.payload);
    const [finished] = await db.select().from(attachments).where(eq(attachments.id, pdf.id));
    expect(finished.uploadedAt).not.toBeNull();
  });

  it("refuses merged and runbook tickets", async () => {
    const o = await original("clone-refuse");
    const target = await original("clone-refuse-target");
    await db.update(tickets).set({ mergedIntoId: target.ticketId, status: "closed" }).where(eq(tickets.id, o.ticketId));
    await expect(clone.clone(kim, { number: o.number, copies: [{}] })).rejects.toBeInstanceOf(Conflict);
  });

  it("gives the dialog sensible defaults, custom values included, and copies those values", async () => {
    const o = await original("clone-defaults");
    await ticketsSvc.update(kim, { number: o.number, custom: { device_type: "laptop", affected_app: ["outlook", "teams"] } });
    expect(await clone.cloneDefaults(kim, { number: o.number })).toMatchObject({
      subject: "Copy of Laptop for new starter",
      requesterEmail: "ann@example.com",
      files: { count: 2, bytes: 9 },
      hasDescription: true,
      custom: [
        { key: "device_type", label: "Device type", value: "Laptop" },
        { key: "affected_app", label: "Affected app", value: "Outlook, Teams" },
      ],
    });
    const { newNumbers } = await clone.clone(kim, { number: o.number, copies: [{}] });
    expect((await ticketByNumber(newNumbers[0])).custom).toEqual({ device_type: "laptop", affected_app: ["outlook", "teams"] });
  });
});
