// Files by email against a real Postgres: pictures inside received mail
// become inline attachments, replies send their pictures as cid: parts and
// their files as attachments, and nobody can send a file that isn't theirs
// to send (wrong ticket, someone else's upload, unfinished or already sent).

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readCapturedAttachment, readOutbox } from "@/lib/adapters/email/capture";
import { buildEml } from "@/lib/adapters/email/dev-inbound";
import { systemActor, userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { attachments, messages, ticketEvents, tickets, users } from "@/lib/db/schema";
import { parseEml } from "@/lib/email/parse-eml";
import { ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const SUPPORT = "help@acme-robotics.example";
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const PDF = Buffer.from("%PDF-1.4 fictional test file");

describe("attachments by email", { timeout: 120_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let intake: typeof import("./intake");
  let svc: typeof import("./tickets");
  let agent: Actor;
  let agentId: string;
  let otherAgentId: string;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-attachments-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.BLOB_DRIVER = "local";
    process.env.BLOB_LOCAL_DIR = path.join(dataDir, "blob");
    process.env.SUPPORT_EMAIL = SUPPORT;
    intake = await import("./intake");
    svc = await import("./tickets");
    db = (await import("@/lib/db/client")).getDb();
    const [a, b] = await db
      .insert(users)
      .values([
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
        { email: "leo@acme-robotics.example", name: "Leo Agent", role: "agent" },
      ])
      .returning();
    // Like an install after migration 0013: every agent is in the default team ("Service Desk").
    await db.execute(sql`insert into team_members (team_id, user_id) select '00000000-0000-4000-8000-00000000c001', id from users where role in ('agent', 'admin') on conflict do nothing`);
    agentId = a.id;
    otherAgentId = b.id;
    agent = userActor({ id: a.id, role: "agent" });
  }, 180_000);

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  }, 60_000);

  let outboxBefore = 0;
  beforeEach(async () => {
    outboxBefore = (await readOutbox()).length;
  });
  const newMail = async () => (await readOutbox()).slice(outboxBefore);

  async function newTicket(subject: string) {
    const t = await svc.create(agent, { subject, bodyText: "It broke.", requesterEmail: "ann@acme-robotics.example", requesterName: "Ann Lee" });
    const [row] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, t.number));
    return { number: t.number, id: row.id };
  }

  /** The files on one message, as the ticket view gets them. */
  async function filesShown(number: number, messageId: string) {
    const items = await svc.timeline(agent, { number });
    const message = items.find((i) => i.kind === "message" && i.id === messageId);
    if (!message || message.kind !== "message") throw new Error("message not on the timeline");
    return message.attachments;
  }

  /** What the upload service does: the file in blob storage, a row with no message yet. */
  async function upload(
    ticketId: string,
    file: { filename: string; contentType: string; content: Buffer; size?: number },
    by = agentId,
    uploadedAt: Date | null = new Date(),
  ) {
    const { getBlobStore } = await import("@/lib/adapters/blob");
    const blobKey = `uploads/${ticketId}/${crypto.randomUUID()}-${file.filename}`;
    await getBlobStore()!.put(blobKey, file.content, file.contentType);
    const [row] = await db
      .insert(attachments)
      .values({ ticketId, uploadedBy: by, filename: file.filename, contentType: file.contentType, size: file.size ?? file.content.length, blobKey, uploadedAt })
      .returning();
    return row.id;
  }

  it("a received picture becomes an inline attachment; other files stay attachments; remote images stay hidden", async () => {
    const result = await intake.receiveEmail(
      systemActor(),
      await parseEml(
        buildEml({
          from: { address: "noor@northwind-labs.example", name: "Noor Haddad" },
          to: SUPPORT,
          subject: "Error on screen",
          text: "See the screenshot and the log.",
          html: '<p>See:</p><img src="cid:shot1@northwind-labs.example" alt="screen"><img src="https://tracker.example/open.gif">',
          attachments: [
            { filename: "screen.png", contentType: "image/png", contentBase64: PNG.toString("base64"), contentId: "shot1@northwind-labs.example" },
            { filename: "log.pdf", contentType: "application/pdf", contentBase64: PDF.toString("base64") },
          ],
        }),
      ),
    );
    if (result.status !== "stored") throw new Error(JSON.stringify(result));

    const rows = await db.select().from(attachments).where(eq(attachments.messageId, result.messageId));
    const png = rows.find((r) => r.filename === "screen.png")!;
    const pdf = rows.find((r) => r.filename === "log.pdf")!;
    expect(png).toMatchObject({ inline: true, contentId: "shot1@northwind-labs.example", ticketId: result.ticketId });
    expect(pdf).toMatchObject({ inline: false, contentId: null, ticketId: result.ticketId });

    const [message] = await db.select().from(messages).where(eq(messages.id, result.messageId));
    expect(message.bodyHtmlSanitized).toContain(`<img alt="screen" src="/api/attachments/${png.id}" />`);
    expect(message.bodyHtmlSanitized).toContain('data-remote-src="https://tracker.example/open.gif"');
    expect(message.bodyHtmlSanitized).not.toContain("cid:");

    const [event] = await db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, result.ticketId), eq(ticketEvents.type, "message_added")));
    expect((event.meta as { attachments: unknown }).attachments).toEqual(
      expect.arrayContaining([
        { id: png.id, filename: "screen.png" },
        { id: pdf.id, filename: "log.pdf" },
      ]),
    );

    // What the ticket view gets: a URL per file, which one is inline, none blocked.
    const files = await filesShown(result.ticketNumber, result.messageId);
    expect(files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: png.id, url: `/api/attachments/${png.id}`, inline: true, blocked: false }),
        expect.objectContaining({ id: pdf.id, url: `/api/attachments/${pdf.id}`, inline: false, blocked: false }),
      ]),
    );
  });

  it("flags received files that could run code", async () => {
    const result = await intake.receiveEmail(
      systemActor(),
      await parseEml(
        buildEml({
          from: "omar@acme-robotics.example",
          to: SUPPORT,
          subject: "Installer",
          text: "Is this safe?",
          attachments: [{ filename: "setup.exe", contentType: "application/octet-stream", contentBase64: Buffer.from("MZ").toString("base64") }],
        }),
      ),
    );
    if (result.status !== "stored") throw new Error(JSON.stringify(result));
    expect(await filesShown(result.ticketNumber, result.messageId)).toEqual([expect.objectContaining({ filename: "setup.exe", blocked: true, inline: false })]);
  });

  it("a rich reply sends its picture as a cid: part and its file as an attachment", async () => {
    const t = await newTicket("Printer settings");
    const png = await upload(t.id, { filename: "settings.png", contentType: "image/png", content: PNG });
    const pdf = await upload(t.id, { filename: "guide.pdf", contentType: "application/pdf", content: PDF });

    const { messageId } = await svc.reply(agent, {
      number: t.number,
      bodyHtml: `<p>Use <strong>these</strong> settings:</p><img src="/api/attachments/${png}" alt="settings"><script>x()</script>`,
      attachmentIds: [pdf],
    });
    await svc.runPendingWork(t.number);

    const [message] = await db.select().from(messages).where(eq(messages.id, messageId));
    expect(message.bodyText).toBe("Use these settings:");
    expect(message.bodyHtmlSanitized).toBe(`<p>Use <strong>these</strong> settings:</p><img alt="settings" src="/api/attachments/${png}" />`);
    const rows = await db.select().from(attachments).where(eq(attachments.messageId, messageId));
    expect(rows.find((r) => r.id === png)).toMatchObject({ inline: true, contentId: `${png}@unseat` });
    expect(rows.find((r) => r.id === pdf)).toMatchObject({ inline: false, contentId: null });

    const [sent] = await newMail();
    expect(sent.text).toBe("Use these settings:");
    expect(sent.html).toBe(`<p>Use <strong>these</strong> settings:</p><img alt="settings" src="cid:${png}@unseat" />`);
    expect(sent.attachments?.map((a) => [a.filename, a.contentType, a.contentId ?? null])).toEqual([
      ["settings.png", "image/png", `${png}@unseat`],
      ["guide.pdf", "application/pdf", null],
    ]);
    expect((await readCapturedAttachment(sent.attachments![0])).equals(PNG)).toBe(true);
    expect((await readCapturedAttachment(sent.attachments![1])).equals(PDF)).toBe(true);

    const added = await db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, t.id), eq(ticketEvents.type, "message_added")));
    const event = added.find((e) => (e.meta as { messageId?: string }).messageId === messageId)!;
    expect((event.meta as { attachments: unknown }).attachments).toEqual([
      { id: png, filename: "settings.png" },
      { id: pdf, filename: "guide.pdf" },
    ]);
  });

  it("refuses files that aren't the sender's to send, and saves nothing", async () => {
    const t = await newTicket("Refusals");
    const other = await newTicket("Another ticket");
    const cases = {
      someoneElses: await upload(t.id, { filename: "a.pdf", contentType: "application/pdf", content: PDF }, otherAgentId),
      otherTicket: await upload(other.id, { filename: "b.pdf", contentType: "application/pdf", content: PDF }),
      unfinished: await upload(t.id, { filename: "c.pdf", contentType: "application/pdf", content: PDF }, agentId, null),
    };
    const messagesBefore = (await db.select().from(messages).where(eq(messages.ticketId, t.id))).length;
    for (const id of Object.values(cases)) {
      const attempt = svc.reply(agent, { number: t.number, bodyText: "Here it is.", attachmentIds: [id] });
      await expect(attempt).rejects.toBeInstanceOf(ValidationFailed);
      await expect(attempt).rejects.toMatchObject({ issues: { attachmentIds: expect.stringContaining("can't be attached") } });
    }
    // An image in the HTML is checked the same way.
    await expect(
      svc.addNote(agent, { number: t.number, bodyHtml: `<img src="/api/attachments/${cases.otherTicket}">` }),
    ).rejects.toBeInstanceOf(ValidationFailed);
    expect(await db.select().from(messages).where(eq(messages.ticketId, t.id))).toHaveLength(messagesBefore);

    // Already sent: a file goes out once.
    const mine = await upload(t.id, { filename: "d.pdf", contentType: "application/pdf", content: PDF });
    await svc.reply(agent, { number: t.number, bodyText: "First.", attachmentIds: [mine] });
    await expect(svc.reply(agent, { number: t.number, bodyText: "Again.", attachmentIds: [mine] })).rejects.toBeInstanceOf(ValidationFailed);
  });

  it("enforces the limits and blocked types on the server", async () => {
    const t = await newTicket("Limits");
    const exe = await upload(t.id, { filename: "tool.exe", contentType: "application/octet-stream", content: Buffer.from("MZ") });
    await expect(svc.reply(agent, { number: t.number, bodyText: "x", attachmentIds: [exe] })).rejects.toMatchObject({
      issues: { attachmentIds: expect.stringContaining("can run code") },
    });
    const big = await upload(t.id, { filename: "big.zip", contentType: "application/zip", content: PDF, size: 11 * 1024 * 1024 });
    await expect(svc.reply(agent, { number: t.number, bodyText: "x", attachmentIds: [big] })).rejects.toMatchObject({
      issues: { attachmentIds: expect.stringContaining("up to 10 MB") },
    });
    const parts = await Promise.all(
      [1, 2, 3].map((n) => upload(t.id, { filename: `part${n}.zip`, contentType: "application/zip", content: PDF, size: 9 * 1024 * 1024 })),
    );
    await expect(svc.reply(agent, { number: t.number, bodyText: "x", attachmentIds: parts })).rejects.toMatchObject({
      issues: { attachmentIds: expect.stringContaining("up to 25 MB") },
    });
    // Nothing at all to send.
    await expect(svc.reply(agent, { number: t.number, bodyHtml: "<p> </p>" })).rejects.toMatchObject({ issues: { bodyText: expect.any(String) } });
  });

  it("a note keeps its files in the app and sends nothing; a files-only reply is fine", async () => {
    const t = await newTicket("Notes");
    const png = await upload(t.id, { filename: "trace.png", contentType: "image/png", content: PNG });
    const { messageId } = await svc.addNote(agent, { number: t.number, bodyHtml: `<p>Trace:</p><img src="/api/attachments/${png}">` });
    await svc.runPendingWork(t.number);
    expect(await newMail()).toHaveLength(0);
    const [row] = await db.select().from(attachments).where(eq(attachments.id, png));
    expect(row).toMatchObject({ messageId, inline: true });

    const pdf = await upload(t.id, { filename: "invoice.pdf", contentType: "application/pdf", content: PDF });
    await svc.reply(agent, { number: t.number, attachmentIds: [pdf] });
    await svc.runPendingWork(t.number);
    const [sent] = await newMail();
    expect(sent.html).toBeUndefined();
    expect(sent.attachments?.map((a) => a.filename)).toEqual(["invoice.pdf"]);
  });
});
