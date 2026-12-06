// Email intake against a real Postgres (Step 3 done-when):
// - an inbound email creates a ticket; a reply lands on the same ticket
// - an out-of-office reply creates nothing
// - an agent's email reply to a notification reaches the requester
// Outbound mail goes to the capture driver (a temp folder), not the internet.

import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildEml, type DevInboundJson } from "@/lib/adapters/email/dev-inbound";
import { readOutbox } from "@/lib/adapters/email/capture";
import { systemActor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { accounts, attachments, jobs, messages, notifications, ticketEvents, tickets, users, workflowRuns, workflows } from "@/lib/db/schema";
import { parseEml } from "@/lib/email/parse-eml";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const SUPPORT = "help@acme-robotics.example";

describe("email intake", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let intake: typeof import("./intake");

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-intake-"));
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

  // Each test reads only the mail sent during that test.
  let outboxBefore = 0;
  beforeEach(async () => {
    outboxBefore = (await readOutbox()).length;
  });
  const newMail = async () => (await readOutbox()).slice(outboxBefore);

  async function receive(json: DevInboundJson) {
    const result = await intake.receiveEmail(systemActor(), await parseEml(buildEml(json)));
    if (result.status === "stored") await intake.runTicketJobs(result.ticketId);
    return result;
  }

  function stored(result: Awaited<ReturnType<typeof receive>>) {
    if (result.status !== "stored") throw new Error(`expected stored, got ${JSON.stringify(result)}`);
    return result;
  }

  async function eventsFor(ticketId: string) {
    return db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, ticketId)).orderBy(ticketEvents.createdAt);
  }

  async function createAgent(email: string, name: string) {
    const [agent] = await db.insert(users).values({ email, name, role: "agent" }).returning();
    return agent;
  }

  it("creates a ticket, a credential-less requester, events and an acknowledgement", async () => {
    const result = stored(
      await receive({
        from: '"Ann Lee" <ann@acme-robotics.example>',
        to: SUPPORT,
        cc: "Bob Ito <bob@acme-robotics.example>",
        subject: "VPN keeps dropping",
        text: "Since this morning the VPN disconnects every 5 minutes.",
        html: '<p onclick="x()">Since this morning<script>bad()</script></p>',
      }),
    );
    expect(result.createdTicket).toBe(true);

    const [ticket] = await db.select().from(tickets).where(eq(tickets.id, result.ticketId));
    expect(ticket.subject).toBe("VPN keeps dropping");
    expect(ticket.status).toBe("new");

    const [ann] = await db.select().from(users).where(eq(users.email, "ann@acme-robotics.example"));
    expect(ann).toMatchObject({ role: "requester", name: "Ann Lee" });
    expect(await db.select().from(accounts).where(eq(accounts.userId, ann.id))).toHaveLength(0);

    const [inbound] = await db
      .select()
      .from(messages)
      .where(and(eq(messages.ticketId, result.ticketId), eq(messages.direction, "in")));
    expect(inbound.cc).toEqual([{ address: "bob@acme-robotics.example", name: "Bob Ito" }]);
    expect(inbound.bodyHtmlSanitized).toBe("<p>Since this morning</p>");
    expect(inbound.rawBlobKey).toMatch(/raw\.eml$/);

    // Intake's own events, then the built-in "Acknowledge new requests"
    // workflow (migration 0010) replying. The AI pipeline may add ai_step
    // events after these.
    const types = (await eventsFor(result.ticketId)).map((e) => e.type).filter((t) => t !== "ai_step");
    expect(types).toEqual(["created", "message_added", "sla_applied", "message_added", "workflow_ran"]);
    // An automatic acknowledgement isn't an answer: the ticket stays new and
    // the first-response clock keeps running.
    const [afterAck] = await db.select().from(tickets).where(eq(tickets.id, result.ticketId));
    expect(afterAck.status).toBe("new");
    expect(afterAck.firstResponseAt).toBeNull();

    const mail = await newMail();
    expect(mail).toHaveLength(1);
    expect(mail[0].to).toEqual([{ address: "ann@acme-robotics.example", name: "Ann Lee" }]);
    expect(mail[0].cc).toEqual([{ address: "bob@acme-robotics.example", name: "Bob Ito" }]);
    expect(mail[0].subject).toBe(`Re: VPN keeps dropping [#${result.ticketNumber}]`);
    expect(mail[0].from.address).toBe(SUPPORT);
    // Marked as an automatic reply, so the requester's own autoresponder stays quiet (RFC 3834).
    expect(mail[0].autoSubmitted).toBe("auto-replied");

    // The workflows + AI job ran (stubs today) and is done.
    const [processJob] = await db.select().from(jobs).where(eq(jobs.idempotencyKey, `ticket.process:${result.messageId}`));
    expect(processJob.status).toBe("done");
  });

  it("threads a reply by In-Reply-To onto the same ticket", async () => {
    const first = stored(await receive({ from: "carol@acme-robotics.example", subject: "Printer jam", text: "Jammed again." }));
    const [ack] = await newMail();
    const reply = stored(
      await receive({
        from: "carol@acme-robotics.example",
        subject: "Re: whatever the client says",
        text: "Still jammed.\n\nOn Mon, Acme wrote:\n> Thanks",
        inReplyTo: ack.messageId,
        references: [ack.messageId],
      }),
    );
    expect(reply.ticketId).toBe(first.ticketId);
    expect(reply.createdTicket).toBe(false);
    const [processJob] = await db.select().from(jobs).where(eq(jobs.idempotencyKey, `ticket.process:${reply.messageId}`));
    expect(processJob.payload).toMatchObject({ trigger: "reply.received" });
  });

  it("threads by [#123] for a participant but not for a stranger", async () => {
    const first = stored(await receive({ from: "dan@acme-robotics.example", subject: "Monitor flicker", text: "Flickers." }));
    const token = `Re: Monitor flicker [#${first.ticketNumber}]`;
    expect(stored(await receive({ from: "dan@acme-robotics.example", subject: token, text: "More info" })).ticketId).toBe(first.ticketId);
    const stranger = stored(await receive({ from: "mallory@elsewhere.example", subject: token, text: "Let me in" }));
    expect(stranger.ticketId).not.toBe(first.ticketId);
    expect(stranger.createdTicket).toBe(true);
  });

  it("drops out-of-office replies, bulk mail and mail from our own address", async () => {
    const before = (await db.select().from(tickets)).length;
    expect(await receive({ from: "ann@acme-robotics.example", subject: "Automatic reply: VPN", text: "I'm away" })).toMatchObject({ status: "dropped" });
    expect(await receive({ from: "ann@acme-robotics.example", subject: "Hi", text: "x", headers: { "Auto-Submitted": "auto-replied" } })).toMatchObject({ status: "dropped" });
    expect(await receive({ from: "news@vendor.example", subject: "Deals", text: "x", headers: { Precedence: "bulk" } })).toMatchObject({ status: "dropped" });
    expect(await receive({ from: SUPPORT, subject: "Loop", text: "x" })).toMatchObject({ status: "dropped" });
    expect((await db.select().from(tickets)).length).toBe(before);
    expect(await newMail()).toHaveLength(0);
  });

  it("dedupes on Message-ID", async () => {
    const mail = { from: "erin@acme-robotics.example", subject: "Dup", text: "Once", messageId: "<dup-1@acme-robotics.example>" };
    stored(await receive(mail));
    expect(await receive(mail)).toEqual({ status: "duplicate" });
  });

  it("caps acknowledgements at 3 per sender per hour", async () => {
    for (let i = 0; i < 4; i++) stored(await receive({ from: "frank@acme-robotics.example", subject: `Issue ${i}`, text: "x" }));
    expect((await newMail()).filter((m) => m.to[0].address === "frank@acme-robotics.example")).toHaveLength(3);
  });

  it("never acknowledges noreply senders but still opens a ticket", async () => {
    stored(await receive({ from: "noreply@monitor.example", subject: "Disk 95% full on FS01", text: "alert" }));
    expect(await newMail()).toHaveLength(0);
  });

  it("acknowledges through the built-in workflow, which an admin can reword or turn off", async () => {
    const ACK_RULE = "00000000-0000-4000-8000-00000000b001";
    const [rule] = await db.select().from(workflows).where(eq(workflows.id, ACK_RULE));
    expect(rule).toMatchObject({ name: "Acknowledge new requests", enabled: true, trigger: "ticket.created" });

    // The placeholders are filled in: the helpdesk name and the ticket number.
    const first = stored(await receive({ from: "hana@acme-robotics.example", subject: "Badge reader", text: "x" }));
    const [ack] = await newMail();
    expect(ack.text).toContain(`opened ticket #${first.ticketNumber}.`);
    expect(ack.text).not.toContain("{{");
    const [run] = await db.select().from(workflowRuns).where(and(eq(workflowRuns.ticketId, first.ticketId), eq(workflowRuns.workflowId, ACK_RULE)));
    expect(run.actionsApplied).toEqual([{ type: "send_reply_template", ok: true, detail: "reply queued" }]);

    // Turned off, a new request gets no email (and still opens a ticket).
    await db.update(workflows).set({ enabled: false }).where(eq(workflows.id, ACK_RULE));
    try {
      const second = stored(await receive({ from: "hana@acme-robotics.example", subject: "Second badge reader", text: "x" }));
      expect(second.createdTicket).toBe(true);
      expect((await newMail()).filter((m) => m.subject.includes(`[#${second.ticketNumber}]`))).toHaveLength(0);
    } finally {
      await db.update(workflows).set({ enabled: true }).where(eq(workflows.id, ACK_RULE));
    }
  });

  it("logs a workflow reply skipped by loop protection", async () => {
    const result = stored(await receive({ from: "noreply@backup.example", subject: "Backup finished", text: "ok" }));
    expect(await newMail()).toHaveLength(0);
    const [run] = await db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, result.ticketId));
    expect(run.actionsApplied).toEqual([
      { type: "send_reply_template", ok: true, detail: "reply skipped: the requester's address doesn't take replies" },
    ]);
  });

  it("stores attachments in blob storage", async () => {
    const eml = [
      "From: gina@acme-robotics.example",
      `To: ${SUPPORT}`,
      "Subject: Screenshot of the error",
      "Message-ID: <att-1@acme-robotics.example>",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="b1"',
      "",
      "--b1",
      "Content-Type: text/plain",
      "",
      "See attached.",
      "--b1",
      'Content-Type: text/plain; name="error log.txt"',
      'Content-Disposition: attachment; filename="error log.txt"',
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from("ERROR 42").toString("base64"),
      "--b1--",
      "",
    ].join("\r\n");
    const result = stored(await intake.receiveEmail(systemActor(), await parseEml(eml)));
    const files = await db.select().from(attachments).where(eq(attachments.messageId, result.messageId));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ filename: "error log.txt", size: 8 });
    const stored_ = await readdir(path.join(dataDir, "blob", "messages", result.messageId));
    expect(stored_.sort()).toEqual(["1-error_log.txt", "raw.eml"]);
  });

  describe("status on requester reply", () => {
    async function ticketWithStatus(status: "pending" | "resolved" | "closed", from: string) {
      const t = stored(await receive({ from, subject: `Status ${status}`, text: "x" }));
      await db.update(tickets).set({ status, resolvedAt: status === "resolved" ? new Date() : null }).where(eq(tickets.id, t.ticketId));
      return t;
    }

    it("pending goes back to open", async () => {
      const t = await ticketWithStatus("pending", "hana@acme-robotics.example");
      stored(await receive({ from: "hana@acme-robotics.example", subject: `Re: [#${t.ticketNumber}]`, text: "Here you go" }));
      const [ticket] = await db.select().from(tickets).where(eq(tickets.id, t.ticketId));
      expect(ticket.status).toBe("open");
      const changed = (await eventsFor(t.ticketId)).filter((e) => e.type === "status_changed");
      expect(changed).toMatchObject([{ oldValue: "pending", newValue: "open", actorType: "system", meta: { via: "email" } }]);
    });

    it("resolved reopens", async () => {
      const t = await ticketWithStatus("resolved", "ivan@acme-robotics.example");
      stored(await receive({ from: "ivan@acme-robotics.example", subject: `Re: [#${t.ticketNumber}]`, text: "Broken again" }));
      const [ticket] = await db.select().from(tickets).where(eq(tickets.id, t.ticketId));
      expect(ticket).toMatchObject({ status: "open", resolvedAt: null });
      expect((await eventsFor(t.ticketId)).map((e) => e.type)).toContain("reopened");
    });

    it("closed starts a new ticket that points back", async () => {
      const t = await ticketWithStatus("closed", "june@acme-robotics.example");
      const next = stored(await receive({ from: "june@acme-robotics.example", subject: `Re: [#${t.ticketNumber}]`, text: "New problem" }));
      expect(next.createdTicket).toBe(true);
      const [created] = (await eventsFor(next.ticketId)).filter((e) => e.type === "created");
      expect(created.meta).toMatchObject({ previousTicketNumber: t.ticketNumber });
    });
  });

  describe("agent replies by email", () => {
    it("a verified reply to a notification reaches the requester; unverified ones send nothing", async () => {
      const kim = await createAgent("kim@acme-robotics.example", "Kim Agent");
      const leo = await createAgent("leo@acme-robotics.example", "Leo Agent");

      // A ticket assigned to Kim; the requester replies, so Kim is notified.
      const t = stored(await receive({ from: "lena@acme-robotics.example", subject: "Outlook crashes", text: "On start." }));
      await db.update(tickets).set({ assigneeId: kim.id }).where(eq(tickets.id, t.ticketId));
      outboxBefore = (await readOutbox()).length;
      stored(await receive({ from: "lena@acme-robotics.example", subject: `Re: Outlook crashes [#${t.ticketNumber}]`, text: "Any news?" }));
      const [notice] = await newMail();
      expect(notice.to[0].address).toBe("kim@acme-robotics.example");
      expect(notice.messageId).toMatch(/^<unseat-n-\d+-[0-9a-f]{32}@acme-robotics\.example>$/);
      expect(notice.autoSubmitted).toBe("auto-generated");
      const [row] = await db.select().from(notifications).where(eq(notifications.emailMessageId, notice.messageId));
      expect(row.sentAt).not.toBeNull();
      // The token is stored on its own for the equality lookup, and the
      // capture driver's file name is kept as the provider id.
      expect(notice.messageId).toContain(`-${row.replyToken}@`);
      expect(row.providerMessageId).toMatch(/^\d+-[0-9a-f]{8}$/);

      // Spoofed / wrong agent / missing token: stored internally, nothing sent.
      outboxBefore = (await readOutbox()).length;
      const wrongAgent = stored(
        await receive({ from: "leo@acme-robotics.example", subject: notice.subject, text: "Try safe mode", inReplyTo: notice.messageId }),
      );
      expect(wrongAgent.agentReply).toBe("unverified");
      const noToken = stored(await receive({ from: "kim@acme-robotics.example", subject: notice.subject, text: "Try safe mode" }));
      expect(noToken.agentReply).toBe("unverified");
      expect(noToken.ticketId).toBe(t.ticketId);
      expect(await newMail()).toHaveLength(0);
      const [unverified] = await db.select().from(messages).where(eq(messages.id, noToken.messageId));
      expect(unverified).toMatchObject({ visibility: "internal", authorType: "agent" });

      // Genuine reply from Kim to her notification.
      const reply = stored(
        await receive({
          from: "Kim Agent <kim@acme-robotics.example>",
          subject: `Re: ${notice.subject}`,
          text: "Start Outlook in safe mode and disable add-ins.\n\nOn Tue, Acme Support wrote:\n> The requester replied",
          // The agent's HTML quotes our notification (summary, latest message): never forwarded.
          html: "<p>Start Outlook in safe mode and disable add-ins.</p><blockquote>The requester replied. Summary: internal notes here</blockquote>",
          attachments: [{ filename: "steps.pdf", contentType: "application/pdf", contentBase64: Buffer.from("%PDF-1.4").toString("base64") }],
          inReplyTo: notice.messageId,
          references: [notice.messageId],
        }),
      );
      expect(reply.agentReply).toBe("verified");
      expect(reply.ticketId).toBe(t.ticketId);
      const [sent] = await newMail();
      expect(sent.to[0].address).toBe("lena@acme-robotics.example");
      expect(sent.from.address).toBe(SUPPORT);
      expect(sent.text).toBe("Start Outlook in safe mode and disable add-ins.");
      expect(sent.html).toBeUndefined();
      expect(sent.attachments?.map((a) => a.filename)).toEqual(["steps.pdf"]);
      const [forwarded] = await db.select().from(messages).where(eq(messages.id, reply.messageId));
      expect(forwarded.bodyHtmlSanitized).toBeNull();
      expect(sent.subject).toContain(`[#${t.ticketNumber}]`);

      const [ticket] = await db.select().from(tickets).where(eq(tickets.id, t.ticketId));
      expect(ticket.firstResponseAt).not.toBeNull();
      expect(ticket.assigneeId).toBe(kim.id); // email never changes assignment
      const added = (await eventsFor(t.ticketId)).filter((e) => e.type === "message_added" && e.meta.authorType === "agent");
      expect(added.map((e) => e.meta.via)).toEqual(["email", "email", "email"]);
      void leo;

      // The same agent email delivered twice is forwarded once.
      expect(
        await receive({
          from: "kim@acme-robotics.example",
          subject: `Re: ${notice.subject}`,
          text: "dup",
          messageId: "<kim-reply-1@acme-robotics.example>",
          inReplyTo: notice.messageId,
        }),
      ).toMatchObject({ status: "stored", agentReply: "verified" });
      expect(
        await receive({
          from: "kim@acme-robotics.example",
          subject: `Re: ${notice.subject}`,
          text: "dup",
          messageId: "<kim-reply-1@acme-robotics.example>",
          inReplyTo: notice.messageId,
        }),
      ).toEqual({ status: "duplicate" });
    });
  });

  describe("second token carrier: the notification's +n- Reply-To address (D48)", () => {
    it("verifies an agent reply whose headers lost the token, and ignores the address for requesters", async () => {
      const mia = await createAgent("mia@acme-robotics.example", "Mia Agent");
      const t = stored(await receive({ from: "pat@acme-robotics.example", subject: "Wi-Fi slow", text: "Very slow." }));
      await db.update(tickets).set({ assigneeId: mia.id }).where(eq(tickets.id, t.ticketId));
      outboxBefore = (await readOutbox()).length;
      stored(await receive({ from: "pat@acme-robotics.example", subject: `Re: Wi-Fi slow [#${t.ticketNumber}]`, text: "Worse now" }));
      const [notice] = await newMail();
      expect(notice.replyTo?.address).toMatch(/^help\+n-[0-9a-f]{32}@acme-robotics\.example$/);

      // Mia replies; her provider dropped the Message-ID chain and the subject token.
      outboxBefore = (await readOutbox()).length;
      const reply = stored(
        await receive({ from: "mia@acme-robotics.example", to: notice.replyTo!.address, subject: "Re: your ticket", text: "Restart the router." }),
      );
      expect(reply).toMatchObject({ ticketId: t.ticketId, agentReply: "verified" });
      const [sent] = await newMail();
      expect(sent.to[0].address).toBe("pat@acme-robotics.example");

      // The requester writing to the +n- address is just a requester reply.
      const fromRequester = stored(
        await receive({ from: "pat@acme-robotics.example", to: notice.replyTo!.address, subject: `Re: [#${t.ticketNumber}]`, text: "Thanks" }),
      );
      expect(fromRequester).toMatchObject({ ticketId: t.ticketId, agentReply: null });

      // A stranger writing to it gets no special handling: a new ticket.
      const stranger = stored(await receive({ from: "eve@elsewhere.example", to: notice.replyTo!.address, subject: "hello", text: "x" }));
      expect(stranger).toMatchObject({ createdTicket: true, agentReply: null });
    });

    it("treats help+anything@ as our own address", async () => {
      expect(await receive({ from: "help+n-0123@acme-robotics.example", subject: "Loop", text: "x" })).toMatchObject({ status: "dropped" });
    });

    it("skips the email for agents who opted out but keeps the notification row", async () => {
      const [ned] = await db
        .insert(users)
        .values({ email: "ned@acme-robotics.example", name: "Ned Agent", role: "agent", custom: { notifyByEmail: false } })
        .returning();
      const t = stored(await receive({ from: "quinn@acme-robotics.example", subject: "Badge reader", text: "Broken" }));
      await db.update(tickets).set({ assigneeId: ned.id }).where(eq(tickets.id, t.ticketId));
      outboxBefore = (await readOutbox()).length;
      stored(await receive({ from: "quinn@acme-robotics.example", subject: `Re: [#${t.ticketNumber}]`, text: "Still broken" }));
      expect(await newMail()).toHaveLength(0);
      const rows = await db.select().from(notifications).where(eq(notifications.userId, ned.id));
      expect(rows).toHaveLength(1);
      expect(rows[0].sentAt).toBeNull();
      expect(rows[0].meta).toEqual({ skipped: "opted_out" });
      expect(rows[0].replyToken).toMatch(/^[0-9a-f]{32}$/);
    });
  });

  describe("jobs", () => {
    it("backs off and records the error when a job fails, and is safe to run twice", async () => {
      const [job] = await db
        .insert(jobs)
        .values({ type: "email.send", payload: { messageId: "00000000-0000-4000-8000-000000000999" }, idempotencyKey: "test:missing" })
        .returning();
      expect(await intake.runInboxJob(job.id)).toBe("retry");
      const [after] = await db.select().from(jobs).where(eq(jobs.id, job.id));
      expect(after).toMatchObject({ status: "pending", attempts: 1 });
      expect(after.lastError).toMatch(/not found/);
      expect(after.runAfter.getTime()).toBeGreaterThan(Date.now());
      // Not due yet, so a second call does nothing.
      expect(await intake.runInboxJob(job.id)).toBe("skipped");
    });
  });
});
