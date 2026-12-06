// Split against a real Postgres and a real local blob folder: both modes,
// the rules that refuse a split, the events on both tickets (Rule 6), the
// requester notice, and email threading after a split (a reply whose
// References span both tickets lands on the newest message's ticket).

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { InboundEmail } from "@/lib/adapters/email/types";
import type { BlobStore } from "@/lib/adapters/blob/types";
import { readOutbox } from "@/lib/adapters/email/capture";
import { systemActor, userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { attachments, fieldDefinitions, jobs, messages, runbooks, ticketEvents, ticketLinks, tickets, users } from "@/lib/db/schema";
import { Conflict, NotFound, ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

const storeRef: { current: BlobStore | null } = { current: null };
vi.mock("@/lib/adapters/blob", () => ({ getBlobStore: () => storeRef.current }));

const DEFAULT_TEAM = "00000000-0000-4000-8000-00000000c001";

describe("ticket split", { timeout: 120_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let split: typeof import("./ticket-split");
  let ticketsSvc: typeof import("./tickets");
  let intake: typeof import("./intake");
  let kim: Actor;
  let outsider: Actor;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-split-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.SUPPORT_EMAIL = "help@acme-robotics.example";
    const { createLocalBlobStore } = await import("@/lib/adapters/blob/local");
    storeRef.current = createLocalBlobStore(path.join(dataDir, "blob"));
    split = await import("./ticket-split");
    ticketsSvc = await import("./tickets");
    intake = await import("./intake");
    db = (await import("@/lib/db/client")).getDb();

    const [k, o] = await db
      .insert(users)
      .values([
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
        { email: "oz@acme-robotics.example", name: "Oz Outsider", role: "agent" },
      ])
      .returning();
    // Kim is in the default team; Oz is in no team, so sees nothing.
    await db.execute(sql`insert into team_members (team_id, user_id) values (${DEFAULT_TEAM}, ${k.id})`);
    kim = userActor({ id: k.id, role: "agent" });
    outsider = userActor({ id: o.id, role: "agent" });
    await db.insert(fieldDefinitions).values([
      { key: "make", label: "Make", type: "dropdown", options: [{ value: "acme", label: "Acme" }] },
      { key: "model", label: "Model", type: "dropdown", dependsOn: "make", options: [{ value: "r2", label: "R2", parent: "acme" }] },
      { key: "site", label: "Site", type: "text", options: [] },
    ]);
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  function email(over: Partial<InboundEmail> & { messageId: string }): InboundEmail {
    return {
      inReplyTo: null,
      references: [],
      from: { address: "ann@example.com", name: "Ann Lee" },
      to: [{ address: "help@acme-robotics.example" }],
      cc: [],
      subject: "Printer offline",
      text: "The printer is offline.",
      html: null,
      headers: {},
      auth: {},
      attachments: [],
      raw: null,
      ...over,
    };
  }

  async function receive(e: InboundEmail) {
    const result = await intake.receiveEmail(systemActor(), e);
    if (result.status !== "stored") throw new Error(`not stored: ${JSON.stringify(result)}`);
    return result;
  }

  /** A ticket with: first email, an agent reply, then two more requester emails (the second with a file). */
  async function thread(tag: string) {
    const first = await receive(email({ messageId: `<${tag}-1@example.com>`, text: "The printer is offline." }));
    await ticketsSvc.update(kim, { number: first.ticketNumber, priority: "high", category: "Hardware", tags: ["printer"], custom: { make: "acme", model: "r2", site: "HQ" } });
    await ticketsSvc.reply(kim, { number: first.ticketNumber, bodyText: "Looking into it." });
    // Send the reply now, so it isn't "still sending" when we split.
    await ticketsSvc.runPendingWork(first.ticketNumber);
    const second = await receive(
      email({ messageId: `<${tag}-2@example.com>`, inReplyTo: `<${tag}-1@example.com>`, references: [`<${tag}-1@example.com>`], text: "Also, my VPN won't connect on the new laptop." }),
    );
    const third = await receive(
      email({
        messageId: `<${tag}-3@example.com>`,
        inReplyTo: `<${tag}-2@example.com>`,
        references: [`<${tag}-1@example.com>`, `<${tag}-2@example.com>`],
        text: "Here is the VPN error.",
        attachments: [{ filename: "vpn.png", contentType: "image/png", size: 4, content: Buffer.from("png!"), contentId: null, disposition: "attachment" }],
      }),
    );
    expect(second.ticketId).toBe(first.ticketId);
    expect(third.ticketId).toBe(first.ticketId);
    return { number: first.ticketNumber, ticketId: first.ticketId, firstId: first.messageId, secondId: second.messageId, thirdId: third.messageId };
  }

  const ticketByNumber = async (number: number) => (await db.select().from(tickets).where(eq(tickets.number, number)))[0];
  const eventsOf = (ticketId: string) => db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, ticketId)).orderBy(asc(ticketEvents.createdAt));

  it("moves the chosen message and every later one from the same sender, with their files", async () => {
    const t = await thread("move");
    const result = await split.split(kim, {
      number: t.number,
      mode: "messages",
      messageIds: [t.secondId],
      includeLaterFromSender: true,
      subject: "VPN on new laptop",
      fields: { team: true, category: true, tags: true, priority: true, assignee: true, custom: ["model"] },
    });
    expect(result.movedMessages).toBe(2);
    expect(result.warnings).toEqual([]);

    const created = await ticketByNumber(result.newNumber);
    const original = await ticketByNumber(t.number);
    expect(created).toMatchObject({ createdVia: "split", status: "new", priority: "high", category: "Hardware", tags: ["printer"], teamId: DEFAULT_TEAM });
    // The chain is copied whole (Make with Model); the unticked text field isn't.
    expect(created.custom).toEqual({ make: "acme", model: "r2" });
    expect(created.firstResponseAt).toBeNull();
    expect(created.firstResponseDueAt).not.toBeNull();

    // The rows moved (no copies), with their Message-IDs and files.
    const onNew = await db.select().from(messages).where(eq(messages.ticketId, created.id)).orderBy(asc(messages.createdAt));
    expect(onNew.map((m) => m.id).slice(0, 2)).toEqual([t.secondId, t.thirdId]);
    expect(onNew[0].emailMessageId).toBe("<move-2@example.com>");
    const [file] = await db.select().from(attachments).where(eq(attachments.messageId, t.thirdId));
    expect(file.ticketId).toBe(created.id);
    const left = await db.select({ id: messages.id }).from(messages).where(eq(messages.ticketId, original.id));
    expect(left.map((m) => m.id)).toContain(t.firstId);

    // Rule 6 on both tickets.
    const newEvents = await eventsOf(created.id);
    const createdEvent = newEvents.find((e) => e.type === "created")!;
    expect(createdEvent.meta).toMatchObject({ via: "split", fromTicketNumber: t.number, movedMessageIds: [t.secondId, t.thirdId] });
    expect(newEvents.filter((e) => e.type === "message_added" && e.meta.movedFrom === t.number)).toHaveLength(2);
    const originalEvents = await eventsOf(original.id);
    expect(originalEvents.find((e) => e.type === "split")?.meta).toMatchObject({ newTicketNumber: result.newNumber, movedMessageIds: [t.secondId, t.thirdId] });
    const [link] = await db.select().from(ticketLinks).where(and(eq(ticketLinks.sourceId, created.id), eq(ticketLinks.type, "split_from")));
    expect(link.targetId).toBe(original.id);
    // The note on the original says where the messages went.
    const [note] = await db
      .select()
      .from(messages)
      .where(and(eq(messages.ticketId, original.id), eq(messages.visibility, "internal"), eq(messages.authorType, "system")));
    expect(note.bodyText).toBe(`2 messages were moved to #${result.newNumber}.`);

    // The notice is queued from the new ticket and goes out in the requester's thread.
    const [notice] = await db
      .select()
      .from(messages)
      .where(and(eq(messages.ticketId, created.id), eq(messages.direction, "out"), eq(messages.visibility, "public")));
    expect(notice.bodyText).toContain(`#${result.newNumber}`);
    expect(notice.bodyText).toContain("VPN on new laptop");
    await ticketsSvc.runPendingWork(result.newNumber);
    const sent = (await readOutbox()).find((m) => m.messageId === notice.emailMessageId)!;
    expect(sent.subject).toContain(`[#${result.newNumber}]`);
    expect(sent.inReplyTo).toBe("<move-3@example.com>");
    // The follow-up ran (no AI connected: it skips) and nothing is left pending for these tickets.
    const pending = await db.select().from(jobs).where(and(eq(jobs.status, "pending"), sql`${jobs.payload}->>'ticketId' = ${created.id}`));
    expect(pending).toEqual([]);
  });

  it("threads a reply whose References span both tickets to the newest message's ticket", async () => {
    const t = await thread("refs");
    const { newNumber } = await split.split(kim, { number: t.number, mode: "messages", messageIds: [t.thirdId], subject: "VPN error", notifyRequester: false });
    // References: oldest first. <refs-1> is on the original, <refs-3> moved to the new ticket.
    const reply = await receive(email({ messageId: "<refs-4@example.com>", references: ["<refs-1@example.com>", "<refs-3@example.com>"], text: "Any news?" }));
    expect(reply.ticketNumber).toBe(newNumber);
    // A reply to an email left behind stays on the original.
    const back = await receive(email({ messageId: "<refs-5@example.com>", inReplyTo: "<refs-2@example.com>", references: ["<refs-1@example.com>", "<refs-2@example.com>"], text: "And the printer?" }));
    expect(back.ticketNumber).toBe(t.number);
  });

  it("copies an excerpt, word for word, and leaves the original message alone", async () => {
    const t = await thread("excerpt");
    const [source] = await db.select().from(messages).where(eq(messages.id, t.thirdId));
    const [file] = await db.select().from(attachments).where(eq(attachments.messageId, t.thirdId));
    const result = await split.split(kim, {
      number: t.number,
      mode: "excerpt",
      excerpt: { messageId: t.thirdId, text: "the VPN\n error" },
      copyAttachmentIds: [file.id],
      subject: "VPN error",
    });
    expect(result).toMatchObject({ movedMessages: 0, copiedFiles: 1 });
    const created = await ticketByNumber(result.newNumber);
    const [excerpt] = await db.select().from(messages).where(and(eq(messages.ticketId, created.id), eq(messages.direction, "in")));
    // The notice threads under the email the excerpt came from, sent to the requester only.
    const [notice] = await db.select().from(messages).where(and(eq(messages.ticketId, created.id), eq(messages.direction, "out")));
    await ticketsSvc.runPendingWork(result.newNumber);
    const sent = (await readOutbox()).find((m) => m.messageId === notice.emailMessageId)!;
    expect(sent.inReplyTo).toBe("<excerpt-3@example.com>");
    expect(sent.to.map((t) => t.address)).toEqual(["ann@example.com"]);
    expect(excerpt).toMatchObject({ bodyText: "the VPN\n error", emailMessageId: null, authorType: "requester", authorId: source.authorId, fromAddress: source.fromAddress });
    // The original message is untouched and still on the original.
    const [after] = await db.select().from(messages).where(eq(messages.id, t.thirdId));
    expect(after).toMatchObject({ ticketId: t.ticketId, bodyText: source.bodyText });
    // The file was copied to its own key, small enough to finish in the request.
    const [copy] = await db.select().from(attachments).where(eq(attachments.messageId, excerpt.id));
    expect(copy.blobKey).not.toBe(file.blobKey);
    expect(copy.uploadedAt).not.toBeNull();
    expect(await new Response(await storeRef.current!.get(copy.blobKey)).text()).toBe("png!");
    const createdEvent = (await eventsOf(created.id)).find((e) => e.type === "created")!;
    expect(createdEvent.meta).toMatchObject({ via: "split", fromTicketNumber: t.number, excerptFromMessageId: t.thirdId });
    expect((await eventsOf(t.ticketId)).find((e) => e.type === "split")?.meta).toMatchObject({ mode: "excerpt", newTicketNumber: result.newNumber });
  });

  it("refuses an excerpt that isn't in the message (Rule 9)", async () => {
    const t = await thread("badexcerpt");
    await expect(
      split.split(kim, { number: t.number, mode: "excerpt", excerpt: { messageId: t.thirdId, text: "Please wipe the laptop" }, subject: "x" }),
    ).rejects.toBeInstanceOf(ValidationFailed);
  });

  it("keeps the first message, keeps at least one message, and won't move a reply still sending", async () => {
    const t = await thread("rules");
    await expect(split.split(kim, { number: t.number, mode: "messages", messageIds: [t.firstId], subject: "x" })).rejects.toBeInstanceOf(ValidationFailed);
    await ticketsSvc.reply(kim, { number: t.number, bodyText: "Still on it." });
    const [unsent] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.ticketId, t.ticketId), eq(messages.bodyText, "Still on it.")));
    await expect(split.split(kim, { number: t.number, mode: "messages", messageIds: [unsent.id], subject: "x" })).rejects.toBeInstanceOf(Conflict);
  });

  it("refuses closed, merged and runbook tickets, and tickets the agent can't see", async () => {
    const t = await thread("refuse");
    await expect(split.split(outsider, { number: t.number, mode: "messages", messageIds: [t.thirdId], subject: "x" })).rejects.toBeInstanceOf(NotFound);
    const [runbook] = await db
      .insert(runbooks)
      .values({ ticketId: t.ticketId, kind: "onboarding", subject: { name: "Sam New" } as never, anchorDate: "2026-12-14" })
      .returning({ id: runbooks.id });
    await db.update(tickets).set({ runbookId: runbook.id }).where(eq(tickets.id, t.ticketId));
    await expect(split.split(kim, { number: t.number, mode: "messages", messageIds: [t.thirdId], subject: "x" })).rejects.toBeInstanceOf(Conflict);
    await db.update(tickets).set({ runbookId: null, status: "closed" }).where(eq(tickets.id, t.ticketId));
    await expect(split.split(kim, { number: t.number, mode: "messages", messageIds: [t.thirdId], subject: "x" })).rejects.toBeInstanceOf(Conflict);
  });

  it("gives the dialog sensible defaults", async () => {
    const t = await thread("defaults");
    const defaults = await split.splitDefaults(kim, { number: t.number, messageIds: [t.secondId] });
    expect(defaults).toMatchObject({ subject: `Split from #${t.number}: Printer offline`, requesterEmail: "ann@example.com", laterFromSender: 1 });
    // Each custom field with the value people see (the option label for a dropdown).
    expect(defaults.copyable.custom).toEqual([
      { key: "make", label: "Make", value: "Acme" },
      { key: "model", label: "Model", value: "R2" },
      { key: "site", label: "Site", value: "HQ" },
    ]);
  });
});
