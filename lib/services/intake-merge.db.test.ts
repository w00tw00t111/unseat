// Email threading after a merge or split, against a real Postgres (v1.3
// spec 5.5 and 16). The merges here are set up directly in the database
// (merged_into_id, moved messages), so these tests pin down intake's side on
// its own: whichever way a reply finds a merged ticket, it lands on the
// primary, and the rules for strangers and closed tickets still hold.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildEml, type DevInboundJson } from "@/lib/adapters/email/dev-inbound";
import { readOutbox } from "@/lib/adapters/email/capture";
import { systemActor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { messages, teamMembers, ticketEvents, ticketRecipients, tickets, users } from "@/lib/db/schema";
import { parseEml } from "@/lib/email/parse-eml";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const SUPPORT = "help@acme-robotics.example";
const DEFAULT_TEAM = "00000000-0000-4000-8000-00000000c001";

describe("intake after merge and split", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let intake: typeof import("./intake");

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-intake-merge-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.BLOB_DRIVER = "local";
    process.env.BLOB_LOCAL_DIR = path.join(dataDir, "blob");
    process.env.SUPPORT_EMAIL = SUPPORT;
    intake = await import("./intake");
    db = (await import("@/lib/db/client")).getDb();
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  let outboxBefore = 0;
  beforeEach(async () => {
    outboxBefore = (await readOutbox()).length;
  });
  const newMail = async () => (await readOutbox()).slice(outboxBefore);

  async function receive(json: DevInboundJson) {
    const result = await intake.receiveEmail(systemActor(), await parseEml(buildEml(json)));
    if (result.status !== "stored") throw new Error(`expected stored, got ${JSON.stringify(result)}`);
    await intake.runTicketJobs(result.ticketId);
    return result;
  }

  /** What a merge leaves behind: the secondary closed and pointing at the primary. Messages move only when asked. */
  async function fakeMerge(secondaryId: string, primaryId: string, opts: { moveMessages: boolean }) {
    await db.update(tickets).set({ status: "closed", mergedIntoId: primaryId, mergedAt: new Date() }).where(eq(tickets.id, secondaryId));
    if (opts.moveMessages) await db.update(messages).set({ ticketId: primaryId }).where(eq(messages.ticketId, secondaryId));
  }

  async function messageAdded(ticketId: string, messageId: string) {
    const rows = await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, ticketId), eq(ticketEvents.type, "message_added")));
    return rows.find((e) => e.meta.messageId === messageId);
  }

  it("a reply to the secondary's acknowledgement lands on the primary, moved or not", async () => {
    const primary = await receive({ from: "ann@acme-robotics.example", subject: "Outlook asks for my password", text: "Again and again." });
    const secondary = await receive({ from: "ann@acme-robotics.example", subject: "Password prompt", text: "Still asking." });
    // Both tickets were acknowledged; take the secondary's.
    const ack = (await newMail()).find((m) => m.subject.includes(`[#${secondary.ticketNumber}]`))!;
    expect(ack).toBeDefined();

    // The acknowledgement stayed on the secondary: the merge pointer is followed.
    await fakeMerge(secondary.ticketId, primary.ticketId, { moveMessages: false });
    const reply = await receive({ from: "ann@acme-robotics.example", subject: `Re: ${ack.subject}`, text: "Any news?", inReplyTo: ack.messageId });
    expect(reply).toMatchObject({ ticketId: primary.ticketId, createdTicket: false });
    expect((await messageAdded(primary.ticketId, reply.messageId))?.meta).toMatchObject({ redirectedFrom: secondary.ticketNumber });

    // With the acknowledgement moved, the header finds the primary directly; nothing to redirect.
    await db.update(messages).set({ ticketId: primary.ticketId }).where(eq(messages.ticketId, secondary.ticketId));
    const again = await receive({ from: "ann@acme-robotics.example", subject: `Re: ${ack.subject}`, text: "Hello?", inReplyTo: ack.messageId });
    expect(again.ticketId).toBe(primary.ticketId);
    expect((await messageAdded(primary.ticketId, again.messageId))?.meta.redirectedFrom).toBeUndefined();
  });

  it("[#secondary] from the secondary's requester lands on the primary; from a stranger it opens a new ticket", async () => {
    const primary = await receive({ from: "bea@acme-robotics.example", subject: "Printer offline", text: "Floor 2." });
    const secondary = await receive({ from: "cal@acme-robotics.example", subject: "Printer not printing", text: "Floor 2 too." });
    await fakeMerge(secondary.ticketId, primary.ticketId, { moveMessages: true });

    // Cal's messages moved to the primary, but Cal is the secondary's requester: still a participant.
    const fromCal = await receive({ from: "cal@acme-robotics.example", subject: `Re: Printer [#${secondary.ticketNumber}]`, text: "Works now?" });
    expect(fromCal).toMatchObject({ ticketId: primary.ticketId, createdTicket: false });
    expect((await messageAdded(primary.ticketId, fromCal.messageId))?.meta).toMatchObject({ redirectedFrom: secondary.ticketNumber });
    // The merged ticket stays closed and merged; the primary took the reply.
    const [sec] = await db.select().from(tickets).where(eq(tickets.id, secondary.ticketId));
    expect(sec).toMatchObject({ status: "closed", mergedIntoId: primary.ticketId });

    // The primary's requester is a participant of the merged pair too.
    const fromBea = await receive({ from: "bea@acme-robotics.example", subject: `Re: [#${secondary.ticketNumber}]`, text: "Thanks" });
    expect(fromBea.ticketId).toBe(primary.ticketId);

    const stranger = await receive({ from: "mallory@evil.example", subject: `Re: [#${secondary.ticketNumber}]`, text: "Let me in" });
    expect(stranger.createdTicket).toBe(true);
    expect(stranger.ticketId).not.toBe(primary.ticketId);
  });

  it("a reply to a genuinely closed ticket still opens a new one; so does a merged ticket whose primary is closed", async () => {
    const closed = await receive({ from: "dee@acme-robotics.example", subject: "Monitor flicker", text: "Flickers." });
    await db.update(tickets).set({ status: "closed" }).where(eq(tickets.id, closed.ticketId));
    const next = await receive({ from: "dee@acme-robotics.example", subject: `Re: [#${closed.ticketNumber}]`, text: "Back again" });
    expect(next.createdTicket).toBe(true);
    const [created] = await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, next.ticketId), eq(ticketEvents.type, "created")));
    expect(created.meta).toMatchObject({ previousTicketNumber: closed.ticketNumber });

    // The closed check runs after the pointer: a merged ticket defers to its primary's status.
    const primary = await receive({ from: "eli@acme-robotics.example", subject: "Dock not charging", text: "Dead." });
    const secondary = await receive({ from: "eli@acme-robotics.example", subject: "Dock dead", text: "Still dead." });
    await fakeMerge(secondary.ticketId, primary.ticketId, { moveMessages: true });
    await db.update(tickets).set({ status: "closed" }).where(eq(tickets.id, primary.ticketId));
    const later = await receive({ from: "eli@acme-robotics.example", subject: `Re: [#${secondary.ticketNumber}]`, text: "Again" });
    expect(later.createdTicket).toBe(true);
    const [laterCreated] = await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, later.ticketId), eq(ticketEvents.type, "created")));
    expect(laterCreated.meta).toMatchObject({ previousTicketNumber: primary.ticketNumber });
  });

  it("an agent's reply to a notification about the secondary is verified on the primary and reaches its requester", async () => {
    const [kim] = await db.insert(users).values({ email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" }).returning();
    await db.insert(teamMembers).values({ teamId: DEFAULT_TEAM, userId: kim.id });

    const primary = await receive({ from: "fay@acme-robotics.example", subject: "Teams won't start", text: "Crashes." });
    const secondary = await receive({ from: "fay@acme-robotics.example", subject: "Teams crash", text: "On launch." });
    await db.update(tickets).set({ assigneeId: kim.id }).where(eq(tickets.id, secondary.ticketId));
    outboxBefore = (await readOutbox()).length;
    // Fay replies on the secondary, so Kim gets a notification about it.
    await receive({ from: "fay@acme-robotics.example", subject: `Re: [#${secondary.ticketNumber}]`, text: "Any news?" });
    const [notice] = await newMail();
    expect(notice.to[0].address).toBe("kim@acme-robotics.example");

    await fakeMerge(secondary.ticketId, primary.ticketId, { moveMessages: true });
    outboxBefore = (await readOutbox()).length;
    const reply = await receive({
      from: "Kim Agent <kim@acme-robotics.example>",
      subject: `Re: ${notice.subject}`,
      text: "Clear the Teams cache and try again.",
      inReplyTo: notice.messageId,
      references: [notice.messageId],
    });
    expect(reply).toMatchObject({ ticketId: primary.ticketId, agentReply: "verified" });
    const [sent] = await newMail();
    expect(sent.to[0].address).toBe("fay@acme-robotics.example");
    expect(sent.subject).toContain(`[#${primary.ticketNumber}]`);
  });

  it("after a split, a References list spanning two tickets picks the newest", async () => {
    const original = await receive({ from: "gil@acme-robotics.example", subject: "Laptop slow", text: "Very slow." });
    const second = await receive({
      from: "gil@acme-robotics.example",
      subject: `Re: Laptop slow [#${original.ticketNumber}]`,
      text: "Also, VPN fails.",
      messageId: "<gil-vpn@acme-robotics.example>",
    });
    expect(second.ticketId).toBe(original.ticketId);
    const [first] = await db.select().from(messages).where(and(eq(messages.ticketId, original.ticketId), eq(messages.direction, "in")));

    // Split: the VPN message moves to a new ticket.
    const [splitOff] = await db
      .insert(tickets)
      .values({ subject: "VPN fails", requesterId: (await db.select().from(users).where(eq(users.email, "gil@acme-robotics.example")))[0].id, channel: "email", createdVia: "split" })
      .returning();
    await db.update(messages).set({ ticketId: splitOff.id }).where(eq(messages.id, second.messageId));

    // Gil's client lists the whole thread, oldest first, with no In-Reply-To.
    const reply = await receive({
      from: "gil@acme-robotics.example",
      subject: "Re: VPN",
      text: "VPN still failing",
      references: [first.emailMessageId!, "<gil-vpn@acme-robotics.example>"],
    });
    expect(reply.ticketId).toBe(splitOff.id);
  });

  it("a merge that lands while the email is being stored still sends the reply to the primary", async () => {
    const primary = await receive({ from: "jon@acme-robotics.example", subject: "Badge reader broken", text: "Door 3." });
    const secondary = await receive({ from: "jon@acme-robotics.example", subject: "Badge reader", text: "Still broken." });
    // Threading picks the secondary; then, before the transaction, it is merged.
    intake.intakeTestHooks.beforeAppend = async () => {
      intake.intakeTestHooks.beforeAppend = undefined;
      await fakeMerge(secondary.ticketId, primary.ticketId, { moveMessages: true });
    };
    try {
      const reply = await receive({ from: "jon@acme-robotics.example", subject: `Re: [#${secondary.ticketNumber}]`, text: "Any update?" });
      expect(reply).toMatchObject({ ticketId: primary.ticketId, createdTicket: false });
      expect((await messageAdded(primary.ticketId, reply.messageId))?.meta).toMatchObject({ redirectedFrom: secondary.ticketNumber });
      const onSecondary = await db.select().from(messages).where(eq(messages.ticketId, secondary.ticketId));
      expect(onSecondary).toHaveLength(0);
    } finally {
      intake.intakeTestHooks.beforeAppend = undefined;
    }
  });

  it("a close that lands while the email is being stored opens a new ticket pointing back", async () => {
    const t = await receive({ from: "kai@acme-robotics.example", subject: "Projector dim", text: "Room B." });
    intake.intakeTestHooks.beforeAppend = async () => {
      intake.intakeTestHooks.beforeAppend = undefined;
      await db.update(tickets).set({ status: "closed" }).where(eq(tickets.id, t.ticketId));
    };
    try {
      const reply = await receive({ from: "kai@acme-robotics.example", subject: `Re: [#${t.ticketNumber}]`, text: "Still dim" });
      expect(reply.createdTicket).toBe(true);
      const [created] = await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, reply.ticketId), eq(ticketEvents.type, "created")));
      expect(created.meta).toMatchObject({ previousTicketNumber: t.ticketNumber });
    } finally {
      intake.intakeTestHooks.beforeAppend = undefined;
    }
  });

  it("an extra recipient counts as a participant for the subject token", async () => {
    const t = await receive({ from: "hana@acme-robotics.example", subject: "New starter laptop", text: "For Ivo." });
    const stranger = await receive({ from: "ivo@acme-robotics.example", subject: `Re: [#${t.ticketNumber}]`, text: "Hi, I'm Ivo" });
    expect(stranger.createdTicket).toBe(true);

    await db.insert(ticketRecipients).values({ ticketId: t.ticketId, address: "ivo@acme-robotics.example", reason: "agent", addedByType: "system" });
    const ivo = await receive({ from: "ivo@acme-robotics.example", subject: `Re: [#${t.ticketNumber}]`, text: "Hi again" });
    expect(ivo).toMatchObject({ ticketId: t.ticketId, createdTicket: false });

  });
});
