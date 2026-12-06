// Ticket service against a real Postgres (Step 4): every change writes
// ticket_events (Rule 6), filters work for built-in and custom fields
// (Rule 7), the AI stays inside its limits (Rule 8), and requesters only
// ever see their own tickets.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readOutbox } from "@/lib/adapters/email/capture";
import { aiActor, systemActor, userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { fieldDefinitions, jobs, messages, ticketEvents, tickets, users } from "@/lib/db/schema";
import { Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

describe("tickets service", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let svc: typeof import("./tickets");
  let agent: Actor;
  let agentId: string;
  let otherAgentId: string;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-tickets-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.SUPPORT_EMAIL = "help@acme-robotics.example";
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

    await db.insert(fieldDefinitions).values([
      {
        key: "device_type",
        label: "Device type",
        type: "dropdown",
        options: [
          { value: "laptop", label: "Laptop" },
          { value: "phone", label: "Phone" },
        ],
        aiFillable: true,
        requiredToResolve: true,
      },
      {
        key: "affected_app",
        label: "Affected app",
        type: "multiselect",
        options: [
          { value: "outlook", label: "Outlook" },
          { value: "teams", label: "Teams" },
        ],
        aiFillable: false,
      },
    ]);
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  async function newTicket(subject = "VPN down", requesterEmail = "ann@acme-robotics.example") {
    return svc.create(agent, { subject, bodyText: "It broke.", requesterEmail, requesterName: "Ann Lee" });
  }

  async function events(number: number) {
    const [t] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, number));
    return db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, t.id)).orderBy(ticketEvents.createdAt);
  }

  it("create writes created and message_added", async () => {
    const t = await newTicket();
    expect(t).toMatchObject({ subject: "VPN down", status: "new", requester: { email: "ann@acme-robotics.example" } });
    expect((await events(t.number)).map((e) => e.type)).toEqual(["created", "message_added", "sla_applied"]);
  });

  it("writes one event per change and nothing for a no-op", async () => {
    const t = await newTicket("Printer jam");
    await svc.update(agent, {
      number: t.number,
      status: "open",
      priority: "high",
      category: "Hardware",
      summary: "Printer on floor 2 jams.",
      assigneeId: otherAgentId,
      tags: ["Floor2", "printer"],
      custom: { device_type: "laptop", affected_app: ["outlook"] },
    });
    const types = (await events(t.number)).map((e) => `${e.type}:${e.field ?? ""}`);
    expect(types).toEqual(
      expect.arrayContaining([
        "status_changed:status",
        "field_changed:priority",
        "field_changed:category",
        "field_changed:summary",
        "assigned:assignee",
        "tag_added:tags",
        "custom_field_changed:device_type",
        "custom_field_changed:affected_app",
      ]),
    );
    expect(types.filter((x) => x === "tag_added:tags")).toHaveLength(2);
    const count = (await events(t.number)).length;

    // Same values again: nothing new is written.
    await svc.update(agent, { number: t.number, status: "open", priority: "high", tags: ["printer", "floor2"], custom: { device_type: "laptop" } });
    expect((await events(t.number)).length).toBe(count);

    // Removing a tag and clearing a field.
    await svc.update(agent, { number: t.number, tags: ["printer"], custom: { affected_app: null } });
    const last = (await events(t.number)).slice(count).map((e) => `${e.type}:${e.field}`);
    expect(last.sort()).toEqual(["custom_field_changed:affected_app", "tag_removed:tags"]);
    expect((await svc.get(agent, { number: t.number })).custom).toEqual({ device_type: "laptop" });
  });

  it("notifies a new assignee by email, but not when you assign yourself", async () => {
    const t = await newTicket("Monitor flicker");
    const before = (await readOutbox()).length;
    await svc.update(agent, { number: t.number, assigneeId: otherAgentId });
    await svc.runPendingWork(t.number);
    await svc.update(agent, { number: t.number, assigneeId: agentId });
    await svc.runPendingWork(t.number);
    const sent = (await readOutbox()).slice(before);
    expect(sent.map((m) => m.to[0].address)).toEqual(["leo@acme-robotics.example"]);
    // Machine-written notification: marked so out-of-office tools don't answer it (RFC 3834).
    expect(sent[0].autoSubmitted).toBe("auto-generated");
  });

  it("validates custom values and assignees", async () => {
    const t = await newTicket("Validation");
    await expect(svc.update(agent, { number: t.number, custom: { device_type: "toaster" } })).rejects.toBeInstanceOf(ValidationFailed);
    await expect(svc.update(agent, { number: t.number, custom: { nope: "x" } })).rejects.toBeInstanceOf(ValidationFailed);
    const [requester] = await db.select().from(users).where(eq(users.email, "ann@acme-robotics.example"));
    await expect(svc.update(agent, { number: t.number, assigneeId: requester.id })).rejects.toBeInstanceOf(ValidationFailed);
  });

  it("requires required_to_resolve fields, then records resolved_by agent; reopening clears it", async () => {
    const t = await newTicket("Resolve me");
    const err = await svc.update(agent, { number: t.number, status: "resolved" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationFailed);
    expect((err as ValidationFailed).issues.status).toMatch(/Device type/);
    const resolved = await svc.update(agent, { number: t.number, status: "resolved", custom: { device_type: "phone" } });
    expect(resolved).toMatchObject({ status: "resolved", resolvedBy: "agent" });
    expect(resolved.resolvedAt).not.toBeNull();
    const reopened = await svc.update(agent, { number: t.number, status: "open" });
    expect(reopened).toMatchObject({ resolvedBy: null, resolvedAt: null });
    const types = (await events(t.number)).map((e) => e.type);
    expect(types).toContain("resolved");
    expect(types).toContain("reopened");
  });

  it("lets the AI resolve (resolved_by ai) and fill only AI-fillable fields", async () => {
    const t = await newTicket("AI one");
    await expect(svc.update(aiActor(), { number: t.number, custom: { affected_app: ["teams"] } })).rejects.toBeInstanceOf(Forbidden);
    await svc.update(aiActor(), { number: t.number, custom: { device_type: "laptop" }, summary: "Laptop issue." });
    const done = await svc.update(aiActor(), { number: t.number, status: "resolved" });
    expect(done.resolvedBy).toBe("ai");
    const custom = (await events(t.number)).find((e) => e.type === "custom_field_changed");
    expect(custom?.actorType).toBe("ai");
  });

  it("reply sends an email, sets first response, moves new to open", async () => {
    const t = await newTicket("Reply test", "reply@acme-robotics.example");
    const before = (await readOutbox()).length;
    const { messageId } = await svc.reply(agent, { number: t.number, bodyText: "Try restarting." });
    await svc.runPendingWork(t.number);
    const sent = (await readOutbox()).slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ text: "Try restarting.", to: [{ address: "reply@acme-robotics.example" }] });
    // A person wrote it: no Auto-Submitted header.
    expect(sent[0].autoSubmitted).toBeUndefined();
    const after = await svc.get(agent, { number: t.number });
    expect(after.status).toBe("open");
    expect(after.firstResponseAt).not.toBeNull();
    const [job] = await db.select().from(jobs).where(eq(jobs.idempotencyKey, `email.send:${messageId}`));
    expect(job.status).toBe("done");
  });

  it("blocks AI replies unless auto-send allows them", async () => {
    const t = await newTicket("AI reply");
    await expect(svc.reply(aiActor(), { number: t.number, bodyText: "Answer", confidence: 0.99, citedArticleIds: [] })).rejects.toBeInstanceOf(Forbidden);
  });

  it("notes are internal and never emailed; the newest AI note is the draft until a reply goes out", async () => {
    const t = await newTicket("Draft test", "draft@acme-robotics.example");
    const before = (await readOutbox()).length;
    await svc.addNote(agent, { number: t.number, bodyText: "Checked the logs." });
    expect((await svc.get(agent, { number: t.number })).draft).toBeNull();
    const { messageId } = await svc.addNote(aiActor(), { number: t.number, bodyText: "Suggested reply: restart the VPN client." });
    const withDraft = await svc.get(agent, { number: t.number });
    expect(withDraft.draft).toMatchObject({ messageId, bodyText: "Suggested reply: restart the VPN client." });
    const [note] = await db.select().from(messages).where(eq(messages.id, messageId));
    expect(note).toMatchObject({ visibility: "internal", authorType: "ai" });

    await svc.reply(agent, { number: t.number, bodyText: "Please restart the VPN client." });
    await svc.runPendingWork(t.number);
    expect((await svc.get(agent, { number: t.number })).draft).toBeNull();
    // Only the reply was emailed, not the notes.
    expect((await readOutbox()).slice(before).map((m) => m.text)).toEqual(["Please restart the VPN client."]);

    const list = await svc.listMessages(aiActor(), { number: t.number });
    expect(list.map((m) => m.authorType)).toEqual(["requester", "agent", "ai", "agent"]);
    expect(Object.keys(list[0]).sort()).toEqual(["authorType", "bodyText", "createdAt", "direction", "fromAddress", "id", "visibility"]);
  });

  it("filters by view, built-in fields, custom fields and search, with cursor pages", async () => {
    const a = await newTicket("Filter laptop 50%_off", "filter-a@acme-robotics.example");
    const b = await newTicket("Filter phone", "filter-b@northwind-labs.example");
    await svc.update(agent, { number: a.number, custom: { device_type: "laptop", affected_app: ["outlook", "teams"] }, priority: "urgent" });
    await svc.update(agent, { number: b.number, custom: { device_type: "phone" }, assigneeId: agentId });

    const numbers = async (input: Parameters<typeof svc.list>[1]) => (await svc.list(agent, input)).items.map((t) => t.number);
    expect(await numbers({ custom: { device_type: "laptop" }, search: "Filter" })).toEqual([a.number]);
    expect(await numbers({ custom: { affected_app: "teams" } })).toContain(a.number);
    expect(await numbers({ custom: { device_type: ["laptop", "phone"] }, search: "Filter" })).toEqual([b.number, a.number]);
    expect(await numbers({ priority: ["urgent"], search: "filter" })).toEqual([a.number]);
    expect(await numbers({ view: "mine" })).toContain(b.number);
    expect(await numbers({ view: "mine" })).not.toContain(a.number);
    expect(await numbers({ search: "northwind-labs" })).toEqual([b.number]);
    expect(await numbers({ search: `#${a.number}` })).toEqual([a.number]);
    // "%" and "_" are literal, not wildcards.
    expect(await numbers({ search: "50%_off" })).toEqual([a.number]);
    expect(await numbers({ search: "5_%" })).toEqual([]);
    await expect(svc.list(agent, { custom: { unknown_field: "x" } })).rejects.toBeInstanceOf(ValidationFailed);

    // Walk every ticket two at a time: no repeats, nothing missing.
    const all = await numbers({ limit: 100 });
    const seen: number[] = [];
    let cursor: string | undefined;
    do {
      const page = await svc.list(agent, { limit: 2, cursor });
      seen.push(...page.items.map((t) => t.number));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(all);
  });

  it("requesters only see their own tickets", async () => {
    const mine = await newTicket("Mine", "iso-1@acme-robotics.example");
    const theirs = await newTicket("Theirs", "iso-2@acme-robotics.example");
    const [me] = await db.select().from(users).where(eq(users.email, "iso-1@acme-robotics.example"));
    const requester = userActor({ id: me.id, role: "requester" });
    expect((await svc.list(requester, { limit: 100 })).items.map((t) => t.number)).toEqual([mine.number]);
    expect((await svc.get(requester, { number: mine.number })).number).toBe(mine.number);
    await expect(svc.get(requester, { number: theirs.number })).rejects.toBeInstanceOf(Forbidden);
    await expect(svc.update(requester, { number: mine.number, status: "resolved" })).rejects.toBeInstanceOf(Forbidden);
    await expect(svc.reply(requester, { number: mine.number, bodyText: "x" })).rejects.toBeInstanceOf(Forbidden);
    // Internal notes are hidden from requesters.
    await svc.addNote(agent, { number: mine.number, bodyText: "secret" });
    expect((await svc.listMessages(requester, { number: mine.number })).map((m) => m.visibility)).toEqual(["public"]);
  });

  it("queues ticket.updated workflows for people's edits only, with what changed", async () => {
    const created = await newTicket("Workflow trigger");
    const [t] = await db.select({ id: tickets.id, number: tickets.number }).from(tickets).where(eq(tickets.number, created.number));
    const workflowJobs = async () =>
      (await db.select().from(jobs).where(eq(jobs.type, "workflows.run"))).filter(
        (j) => (j.payload as { ticketId: string }).ticketId === t.id,
      );
    await svc.update(agent, { number: t.number, priority: "high", tags: ["vip"] });
    const [job] = await workflowJobs();
    expect(job.payload).toMatchObject({
      trigger: "ticket.updated",
      changes: { priority: { from: "normal", to: "high" }, tags: { from: [], to: ["vip"] } },
    });
    expect(job.idempotencyKey).toBe(`workflows:${(job.payload as { eventKey: string }).eventKey}`);
    // Workflow, AI and system changes never queue another run (no double cascade).
    await svc.update(systemActor(), { number: t.number, priority: "low" });
    await svc.update(aiActor(), { number: t.number, category: "Hardware" });
    expect(await workflowJobs()).toHaveLength(1);
  });

  it("runs inside a caller's transaction and rolls back with it", async () => {
    const t = await newTicket("Caller transaction");
    const [row] = await db.select().from(tickets).where(eq(tickets.number, t.number));
    const eventCount = async () => (await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, row.id))).length;
    const jobCount = async () =>
      (await db.select().from(jobs)).filter((j) => (j.payload as { ticketId?: string }).ticketId === row.id).length;
    const before = { events: await eventCount(), jobs: await jobCount() };

    // Like the workflow engine: several writes in one outer transaction, then a failure.
    await expect(
      db.transaction(async (tx) => {
        await svc.update(agent, { number: t.number, priority: "urgent", assigneeId: otherAgentId, status: "open" }, tx);
        await svc.addNote(agent, { number: t.number, bodyText: "Escalating." }, tx);
        await svc.reply(agent, { number: t.number, bodyText: "On it." }, tx);
        // Visible inside the transaction...
        const [inside] = await tx.select().from(tickets).where(eq(tickets.id, row.id));
        expect(inside.priority).toBe("urgent");
        throw new Error("a later workflow action failed");
      }),
    ).rejects.toThrow("a later workflow action failed");

    // ...and gone after it rolled back: no change, no event, no message, no queued email or job.
    const [after] = await db.select().from(tickets).where(eq(tickets.id, row.id));
    expect(after).toMatchObject({ priority: row.priority, status: row.status, assigneeId: null, firstResponseAt: null });
    expect(await eventCount()).toBe(before.events);
    expect(await jobCount()).toBe(before.jobs);
    expect(await db.select().from(messages).where(eq(messages.ticketId, row.id))).toHaveLength(1);

    // Committed when the outer transaction succeeds.
    await db.transaction((tx) => svc.update(agent, { number: t.number, priority: "high" }, tx));
    expect((await db.select().from(tickets).where(eq(tickets.id, row.id)))[0].priority).toBe("high");
  });

  it("timeline merges messages and events in order", async () => {
    const t = await newTicket("Timeline");
    await svc.update(agent, { number: t.number, status: "open" });
    const items = await svc.timeline(agent, { number: t.number });
    expect(items.map((i) => (i.kind === "event" ? i.type : i.kind))).toEqual(["created", "message", "message_added", "sla_applied", "status_changed"]);
    const status = items.find((i) => i.kind === "event" && i.type === "status_changed");
    expect(status).toMatchObject({ actorName: "Kim Agent" });
    await expect(svc.timeline(agent, { number: 99999 })).rejects.toBeInstanceOf(NotFound);
  });

  it("seeds demo tickets once", async () => {
    expect((await svc.seedDemoTickets(systemActor())).created).toBe(8);
    expect((await svc.seedDemoTickets(systemActor())).created).toBe(0);
    const aiResolved = await svc.list(agent, { view: "ai_resolved" });
    expect(aiResolved.items.length).toBeGreaterThanOrEqual(2);
    expect(aiResolved.items.every((t) => t.resolvedBy === "ai")).toBe(true);
    const laptops = await svc.list(agent, { custom: { device_type: "laptop" }, search: "coffee" });
    expect(laptops.items).toHaveLength(1);
  });

  it("filters checkbox fields (No includes untouched) and numbers sent as text", async () => {
    await db.insert(fieldDefinitions).values([
      { key: "vip", label: "VIP", type: "checkbox" },
      { key: "seats", label: "Seats", type: "number" },
    ]);
    const vip = await newTicket("CEO laptop", "ceo@acme-robotics.example");
    await svc.update(agent, { number: vip.number, custom: { vip: true, seats: 12 } });
    const untouched = await newTicket("Mouse broken", "ivy@acme-robotics.example");

    const yes = await svc.list(agent, { view: "all", custom: { vip: "true" }, limit: 100 });
    expect(yes.items.map((t) => t.number)).toEqual([vip.number]);
    const no = await svc.list(agent, { view: "all", custom: { vip: "false" }, limit: 100 });
    expect(no.items.map((t) => t.number)).toContain(untouched.number);
    expect(no.items.map((t) => t.number)).not.toContain(vip.number);
    const seats = await svc.list(agent, { view: "all", custom: { seats: "12" }, limit: 100 });
    expect(seats.items.map((t) => t.number)).toEqual([vip.number]);
  });
  it("sorts by last updated either way, paging with a cursor that never skips or repeats", async () => {
    const tag = `sort${Date.now()}`;
    const made = [];
    for (const name of ["first", "second", "third"]) made.push(await newTicket(`${tag} ${name}`));
    // Touch the first ticket last, so it's the most recently updated.
    await svc.update(agent, { number: made[0].number, priority: "high" });

    const pages = async (sort: { by: "created_at" | "updated_at"; dir: "asc" | "desc" }) => {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await svc.list(agent, { search: tag, sort, limit: 1, cursor });
        seen.push(...page.items.map((t) => t.subject.replace(`${tag} `, "")));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return seen;
    };
    expect(await pages({ by: "updated_at", dir: "desc" })).toEqual(["first", "third", "second"]);
    expect(await pages({ by: "updated_at", dir: "asc" })).toEqual(["second", "third", "first"]);
    expect(await pages({ by: "created_at", dir: "asc" })).toEqual(["first", "second", "third"]);
    expect(await pages({ by: "created_at", dir: "desc" })).toEqual(["third", "second", "first"]);

    // A cursor from one sort can't be replayed on another.
    const page = await svc.list(agent, { search: tag, sort: { by: "updated_at", dir: "desc" }, limit: 1 });
    await expect(svc.list(agent, { search: tag, limit: 1, cursor: page.nextCursor! })).rejects.toBeInstanceOf(ValidationFailed);
  });
  describe("views and conditions", () => {
    it("ANDs filter-bar conditions with the quick filters, and $me is whoever asks", async () => {
      const tag = `cond${Date.now()}`;
      const urgent = await newTicket(`${tag} urgent`);
      const normal = await newTicket(`${tag} normal`);
      await svc.update(agent, { number: urgent.number, priority: "urgent", assigneeId: agentId });
      await svc.update(agent, { number: normal.number, assigneeId: agentId });

      const conditions = { all: [{ field: "assignee", op: "eq" as const, value: { $me: true } }] };
      const mine = await svc.list(agent, { search: tag, conditions });
      expect(mine.items.map((t) => t.number).sort()).toEqual([urgent.number, normal.number].sort());
      expect(mine.archivedFields).toEqual([]);
      // The quick filter narrows the conditions further.
      expect((await svc.list(agent, { search: tag, conditions, priority: ["urgent"] })).items.map((t) => t.number)).toEqual([urgent.number]);
      // For another agent, $me means them: nothing of theirs here.
      const other = userActor({ id: otherAgentId, role: "agent" });
      expect((await svc.list(other, { search: tag, conditions })).items).toEqual([]);
    });

    it("lists a saved view with its own sort, and refuses a view and conditions together", async () => {
      const views = await import("./views");
      const tag = `view${Date.now()}`;
      const first = await newTicket(`${tag} first`);
      await newTicket(`${tag} second`);
      const view = await views.createView(agent, {
        name: `Oldest ${tag}`,
        conditions: { all: [{ field: "status", op: "in", value: ["new", "open"] }] },
        sort: { by: "created_at", dir: "asc" },
      });
      const page = await svc.list(agent, { search: tag, viewId: view.id });
      expect(page.items.map((t) => t.subject)).toEqual([`${tag} first`, `${tag} second`]);
      // An explicit sort wins over the view's.
      const newest = await svc.list(agent, { search: tag, viewId: view.id, sort: { by: "created_at", dir: "desc" } });
      expect(newest.items[1].number).toBe(first.number);

      await expect(
        svc.list(agent, { viewId: view.id, conditions: { all: [{ field: "status", op: "eq", value: "new" }] } }),
      ).rejects.toBeInstanceOf(ValidationFailed);
      // Someone else's private view doesn't exist for you.
      await expect(svc.list(userActor({ id: otherAgentId, role: "agent" }), { viewId: view.id })).rejects.toBeInstanceOf(NotFound);
    });

    it("reports archived fields a view uses, which count as empty", async () => {
      const views = await import("./views");
      const tag = `arch${Date.now()}`;
      const t = await newTicket(`${tag} one`);
      const [field] = await db
        .insert(fieldDefinitions)
        .values({ key: `site_${Date.now()}`, label: "Site", type: "text", options: [] })
        .returning();
      await svc.update(agent, { number: t.number, custom: { [field.key]: "Leeds" } });
      const view = await views.createView(agent, {
        name: `By site ${tag}`,
        conditions: { all: [{ field: `custom.${field.key}`, op: "eq", value: "Leeds" }] },
      });
      expect((await svc.list(agent, { search: tag, viewId: view.id })).items).toHaveLength(1);

      await db.update(fieldDefinitions).set({ archivedAt: new Date() }).where(eq(fieldDefinitions.id, field.id));
      const page = await svc.list(agent, { search: tag, viewId: view.id });
      expect(page.items).toEqual([]);
      expect(page.archivedFields).toEqual([expect.objectContaining({ label: "Site" })]);
    });
  });
});
