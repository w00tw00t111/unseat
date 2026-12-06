// Ticket recipients against a real Postgres (v1.3 spec 4.3): agents add and
// remove extra people who get public replies, every change writes an event
// (Rule 6), and replies Cc everyone still on the list.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readOutbox } from "@/lib/adapters/email/capture";
import { aiActor, userActor, workflowActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { messages, teamMembers, teams, ticketEvents, ticketRecipients, tickets, users } from "@/lib/db/schema";
import { Conflict, Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const DEFAULT_TEAM = "00000000-0000-4000-8000-00000000c001";
const SUPPORT = "help@acme-robotics.example";

describe("ticket recipients", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let svc: typeof import("./recipients");
  let ticketsSvc: typeof import("./tickets");
  let messagesSvc: typeof import("./messages");
  let kim: Actor;
  let hal: Actor;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-recipients-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.SUPPORT_EMAIL = SUPPORT;
    svc = await import("./recipients");
    ticketsSvc = await import("./tickets");
    messagesSvc = await import("./messages");
    db = (await import("@/lib/db/client")).getDb();

    const [k, h] = await db
      .insert(users)
      .values([
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
        { email: "hal@acme-robotics.example", name: "Hal HR", role: "agent" },
      ])
      .returning();
    const [hr] = await db.insert(teams).values({ name: "HR", position: 5 }).returning();
    await db.insert(teamMembers).values([
      { teamId: DEFAULT_TEAM, userId: k.id },
      { teamId: hr.id, userId: h.id },
    ]);
    kim = userActor({ id: k.id, role: "agent" });
    hal = userActor({ id: h.id, role: "agent" });
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  async function newTicket(subject: string) {
    return ticketsSvc.create(kim, { subject, bodyText: "It broke.", requesterEmail: "ann@acme-robotics.example", requesterName: "Ann Lee" });
  }

  async function idOf(number: number) {
    const [t] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, number));
    return t.id;
  }

  async function events(number: number) {
    const [t] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, number));
    return db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, t.id), sql`${ticketEvents.type} in ('recipient_added', 'recipient_removed')`))
      .orderBy(ticketEvents.createdAt);
  }

  it("adds, lists and removes people, with an event for each change", async () => {
    const { number } = await newTicket("Shared mailbox access");
    const added = await svc.addRecipient(kim, { number, address: "  Bob@Acme-Robotics.example ", name: "Bob Ito" });
    expect(added).toMatchObject({ address: "bob@acme-robotics.example", name: "Bob Ito", reason: "agent" });
    expect(await svc.listRecipients(kim, { number })).toEqual([expect.objectContaining({ address: "bob@acme-robotics.example" })]);

    expect(await svc.removeRecipient(kim, { number, address: "bob@acme-robotics.example" })).toEqual({ removed: true });
    expect(await svc.listRecipients(kim, { number })).toEqual([]);
    // Removing twice changes nothing and logs nothing.
    expect(await svc.removeRecipient(kim, { number, address: "bob@acme-robotics.example" })).toEqual({ removed: false });

    // Never hard-deleted; adding again brings the same row back.
    const [removedRow] = await db.select().from(ticketRecipients).where(eq(ticketRecipients.address, "bob@acme-robotics.example"));
    expect(removedRow.removedAt).not.toBeNull();
    await svc.addRecipient(kim, { number, address: "bob@acme-robotics.example" });
    const rows = await db.select().from(ticketRecipients).where(eq(ticketRecipients.address, "bob@acme-robotics.example"));
    expect(rows).toHaveLength(1);
    expect(rows[0].removedAt).toBeNull();

    const log = await events(number);
    expect(log.map((e) => [e.type, e.newValue ?? e.oldValue, e.actorType])).toEqual([
      ["recipient_added", "bob@acme-robotics.example", "user"],
      ["recipient_removed", "bob@acme-robotics.example", "user"],
      ["recipient_added", "bob@acme-robotics.example", "user"],
    ]);
    expect(log[0].meta).toMatchObject({ name: "Bob Ito", reason: "agent" });
  });

  it("refuses the requester, our own addresses, repeats and bad addresses", async () => {
    const { number } = await newTicket("Printer offline");
    await expect(svc.addRecipient(kim, { number, address: "ann@acme-robotics.example" })).rejects.toBeInstanceOf(ValidationFailed);
    await expect(svc.addRecipient(kim, { number, address: SUPPORT })).rejects.toBeInstanceOf(ValidationFailed);
    // Plus-tagged notification addresses are ours too (mail loops).
    await expect(svc.addRecipient(kim, { number, address: "help+n-abc@acme-robotics.example" })).rejects.toBeInstanceOf(ValidationFailed);
    await expect(svc.addRecipient(kim, { number, address: "not an email" })).rejects.toBeInstanceOf(ValidationFailed);
    await svc.addRecipient(kim, { number, address: "cara@acme-robotics.example" });
    await expect(svc.addRecipient(kim, { number, address: "CARA@acme-robotics.example" })).rejects.toBeInstanceOf(ValidationFailed);
    expect((await events(number)).filter((e) => e.type === "recipient_added")).toHaveLength(1);
  });

  it("hides another department's ticket and keeps the AI, workflows and requesters out", async () => {
    const { number } = await newTicket("Laptop for new starter");
    await expect(svc.listRecipients(hal, { number })).rejects.toBeInstanceOf(NotFound);
    await expect(svc.addRecipient(hal, { number, address: "x@acme-robotics.example" })).rejects.toBeInstanceOf(NotFound);
    // Rule 8: an email can't get the AI or a workflow to copy someone on replies.
    await expect(svc.addRecipient(aiActor(), { number, address: "x@acme-robotics.example" })).rejects.toBeInstanceOf(Forbidden);
    await expect(svc.addRecipient(workflowActor("wf-1"), { number, address: "x@acme-robotics.example" })).rejects.toBeInstanceOf(Forbidden);
    await expect(svc.removeRecipient(aiActor(), { number, address: "x@acme-robotics.example" })).rejects.toBeInstanceOf(Forbidden);
    // A requester can never change who is copied.
    await expect(svc.addRecipient(userActor({ id: "00000000-0000-4000-8000-000000000999", role: "requester" }), { number, address: "x@acme-robotics.example" })).rejects.toBeInstanceOf(Forbidden);
  });

  it("refuses changes on a merged ticket", async () => {
    const primary = await newTicket("Outlook password prompt");
    const secondary = await newTicket("Outlook keeps asking");
    await db
      .update(tickets)
      .set({ status: "closed", mergedIntoId: await idOf(primary.number), mergedAt: new Date() })
      .where(eq(tickets.number, secondary.number));
    await expect(svc.addRecipient(kim, { number: secondary.number, address: "dan@acme-robotics.example" })).rejects.toBeInstanceOf(Conflict);
  });

  it("addRecipientInTx says why it skipped someone and reports what it added", async () => {
    const id = await idOf((await newTicket("VPN for contractor")).number);
    const results = await db.transaction(async (tx) => [
      await svc.addRecipientInTx(tx, kim, id, { address: "Eve@Acme-Robotics.example", name: "Eve", reason: "merge", meta: { mergeId: "m1" } }),
      await svc.addRecipientInTx(tx, kim, id, { address: "eve@acme-robotics.example", reason: "merge" }),
      await svc.addRecipientInTx(tx, kim, id, { address: "ann@acme-robotics.example", reason: "merge" }),
      await svc.addRecipientInTx(tx, kim, id, { address: SUPPORT, reason: "merge" }),
    ]);
    expect(results).toEqual([
      { added: true, address: "eve@acme-robotics.example" },
      { added: false, address: "eve@acme-robotics.example", skipped: "already_added" },
      { added: false, address: "ann@acme-robotics.example", skipped: "requester" },
      { added: false, address: SUPPORT, skipped: "own_address" },
    ]);
    expect(await svc.activeRecipients(db, id)).toEqual([{ address: "eve@acme-robotics.example", name: "Eve" }]);
    const removed = await db.transaction((tx) => svc.removeRecipientInTx(tx, kim, id, "EVE@acme-robotics.example", { mergeId: "m1" }));
    expect(removed).toBe(true);
    expect(await svc.activeRecipients(db, id)).toEqual([]);
  });

  it("Ccs active recipients on public replies, without repeats, and stops after removal", async () => {
    const { number } = await newTicket("Teams calls drop");
    await svc.addRecipient(kim, { number, address: "fay@acme-robotics.example", name: "Fay Ng" });
    await svc.addRecipient(kim, { number, address: "gus@acme-robotics.example" });

    const before = (await readOutbox()).length;
    const first = await ticketsSvc.reply(kim, { number, bodyText: "Looking into it." });
    await messagesSvc.deliverOutboundMessage(first.messageId);
    const [sent] = (await readOutbox()).slice(before);
    expect(sent.to).toEqual([{ address: "ann@acme-robotics.example", name: "Ann Lee" }]);
    expect(sent.cc).toEqual([{ address: "fay@acme-robotics.example", name: "Fay Ng" }, { address: "gus@acme-robotics.example" }]);

    await svc.removeRecipient(kim, { number, address: "gus@acme-robotics.example" });
    const next = (await readOutbox()).length;
    const second = await ticketsSvc.reply(kim, { number, bodyText: "Fixed." });
    await messagesSvc.deliverOutboundMessage(second.messageId);
    const [again] = (await readOutbox()).slice(next);
    expect(again.cc).toEqual([{ address: "fay@acme-robotics.example", name: "Fay Ng" }]);
  });

  it("sends a directed notice (its own In-Reply-To) only to its To line, threaded under that email", async () => {
    const { number } = await newTicket("Monitor flicker");
    await svc.addRecipient(kim, { number, address: "hugo@acme-robotics.example" });
    const id = await idOf(number);
    const [notice] = await db
      .insert(messages)
      .values({
        ticketId: id,
        channel: "email",
        direction: "out",
        visibility: "public",
        authorType: "system",
        fromAddress: SUPPORT,
        to: [{ address: "ivy@acme-robotics.example", name: "Ivy Old" }],
        bodyText: "Your request is now tracked here.",
        emailMessageId: `<notice-${number}@acme-robotics.example>`,
        inReplyTo: "<ivy-original@acme-robotics.example>",
      })
      .returning();
    const before = (await readOutbox()).length;
    await messagesSvc.deliverOutboundMessage(notice.id);
    const [sent] = (await readOutbox()).slice(before);
    expect(sent.to).toEqual([{ address: "ivy@acme-robotics.example", name: "Ivy Old" }]);
    expect(sent.cc).toEqual([]);
    expect(sent.inReplyTo).toBe("<ivy-original@acme-robotics.example>");
    expect(sent.references).toEqual(["<ivy-original@acme-robotics.example>"]);
    expect(sent.subject).toContain(`[#${number}]`);

    // Never to our own address.
    await db.update(messages).set({ to: [{ address: SUPPORT }] }).where(eq(messages.id, notice.id));
    const next = (await readOutbox()).length;
    await messagesSvc.deliverOutboundMessage(notice.id);
    expect((await readOutbox()).slice(next)).toHaveLength(0);
  });
});
