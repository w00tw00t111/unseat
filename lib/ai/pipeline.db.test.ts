// The AI pipeline against a real Postgres, with the keyless mock provider
// (AI_PROVIDER=mock), so no real AI key is ever used. Checks the Step 7
// done-when: triage fills fields, every step is logged (ai_runs + ai_step
// events), a confident KB answer is sent as a queued email when auto-send is
// on, and becomes a draft for an agent otherwise.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemActor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { aiRuns, jobs, messages, ticketEvents, tickets, users } from "@/lib/db/schema";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

describe("AI pipeline (mock provider, real database)", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let pipeline: typeof import("./pipeline");
  let ticketsService: typeof import("@/lib/services/tickets");
  let setSetting: typeof import("@/lib/settings").setSetting;
  let getSetting: typeof import("@/lib/settings").getSetting;
  let agentId: string;
  let passwordArticleId: string;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-ai-"));
    Object.assign(process.env, {
      DATABASE_URL: temp.url,
      AI_PROVIDER: "mock",
      APP_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
      APP_URL: "https://help.acme-robotics.example",
      SUPPORT_EMAIL: "help@acme-robotics.example",
      EMAIL_DRIVER: "capture",
      EMAIL_OUTBOX_DIR: path.join(dataDir, "outbox"),
      BLOB_DRIVER: "local",
      BLOB_LOCAL_DIR: path.join(dataDir, "blob"),
    });

    pipeline = await import("./pipeline");
    ticketsService = await import("@/lib/services/tickets");
    ({ setSetting, getSetting } = await import("@/lib/settings"));
    db = (await import("@/lib/db/client")).getDb();

    const kb = await import("@/lib/services/kb");
    await kb.seedDemoArticles(systemActor());
    const hits = await kb.search(systemActor(), { query: "reset password", limit: 1 });
    passwordArticleId = hits.items[0].id;

    const fields = await import("@/lib/services/fields");
    const deviceType = await fields.save(systemActor(), {
      label: "Device type",
      description: "The kind of device the problem is about.",
      type: "dropdown",
      options: [{ label: "Laptop" }, { label: "Phone" }, { label: "Printer" }],
      aiFillable: true,
    });
    expect(deviceType.key).toBe("device_type");
    const [agent] = await db
      .insert(users)
      .values({ email: "sam@acme-robotics.example", name: "Sam Rivera", role: "agent" })
      .returning({ id: users.id });
    agentId = agent.id;
  });

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
    delete process.env.AI_PROVIDER;
  });

  async function setAutoSend(autoSend: boolean) {
    const current = await getSetting("ai");
    await setSetting("ai", { ...current, autoSend, autoSendThreshold: 0.8 });
  }

  /** A new ticket with one inbound message, as email intake would store it. */
  async function newTicket(subject: string, bodyText: string) {
    const dto = await ticketsService.create(systemActor(), {
      subject,
      bodyText,
      requesterEmail: "jordan@customer.example",
      requesterName: "Jordan Lee",
    });
    const [row] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, dto.number));
    const [message] = await db.select({ id: messages.id }).from(messages).where(eq(messages.ticketId, row.id));
    return { number: dto.number, ticketId: row.id, messageId: message.id };
  }

  async function loadTicket(ticketId: string) {
    const [row] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
    return row;
  }

  async function runsFor(ticketId: string) {
    return db.select().from(aiRuns).where(eq(aiRuns.ticketId, ticketId)).orderBy(asc(aiRuns.createdAt));
  }

  async function aiStepEvents(ticketId: string) {
    return db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, ticketId), eq(ticketEvents.type, "ai_step")))
      .orderBy(asc(ticketEvents.createdAt));
  }

  async function aiMessages(ticketId: string) {
    return db
      .select()
      .from(messages)
      .where(and(eq(messages.ticketId, ticketId), eq(messages.authorType, "ai")))
      .orderBy(asc(messages.createdAt));
  }

  it("auto-answers a how-to question from the KB, cites it, queues the email and resolves", async () => {
    await setAutoSend(true);
    const t = await newTicket("Forgot my password", "Hi, I forgot my password and can't log in on my phone. How do I reset it?");

    const result = await pipeline.runAiPipeline({ ticketId: t.ticketId, messageId: t.messageId, trigger: "ticket.created" });
    expect(result.status).toBe("done");
    expect(result.changedFields).toEqual(expect.arrayContaining(["category", "custom.device_type", "status"]));

    // Triage fields set through the ticket service.
    const ticket = await loadTicket(t.ticketId);
    expect(ticket.category).toBe("Access");
    expect(ticket.custom).toMatchObject({ device_type: "phone" });
    expect(ticket.summary).toBeTruthy();
    expect(ticket.aiState).toBe("done");
    expect(ticket.status).toBe("resolved");
    expect(ticket.resolvedBy).toBe("ai");
    expect(ticket.firstResponseAt).not.toBeNull();

    // Every step is logged: an ai_runs row and an ai_step event each.
    const runs = await runsFor(t.ticketId);
    expect(runs.map((r) => r.step)).toEqual(expect.arrayContaining(["triage", "summary", "kb_search", "answer", "reply"]));
    expect(runs.every((r) => r.status === "ok")).toBe(true);
    // Model steps ran on the mock; the KB search is a database query, and so is
    // the duplicate search when it finds no candidates (no model call then).
    expect(runs.filter((r) => r.step !== "kb_search" && r.step !== "related").every((r) => r.provider === "mock")).toBe(true);
    expect(runs.find((r) => r.step === "kb_search")?.provider).toBe("postgres");
    expect(runs.find((r) => r.step === "related")?.provider).toBe("postgres");
    const steps = (await aiStepEvents(t.ticketId)).map((e) => (e.meta as { step?: string }).step);
    expect(steps).toEqual(expect.arrayContaining(["triage", "summary", "kb_search", "answer", "reply"]));
    expect((await aiStepEvents(t.ticketId)).every((e) => e.actorType === "ai" || e.actorType === "system")).toBe(true);

    // One public AI reply that cites the published article with its link.
    const [reply] = await aiMessages(t.ticketId);
    expect(reply).toMatchObject({ direction: "out", visibility: "public" });
    expect(reply.bodyText).toContain(`- Reset your password: https://help.acme-robotics.example/help/${passwordArticleId}`);
    expect(reply.bodyText).not.toMatch(/\*\*|\]\(/);
    const [added] = await db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, t.ticketId), eq(ticketEvents.type, "message_added"), eq(ticketEvents.actorType, "ai")));
    expect(added.meta).toMatchObject({ citedArticleIds: [passwordArticleId], visibility: "public" });

    // The email is queued as a job (the job runner sends it, not the pipeline).
    const queued = await db.select().from(jobs).where(eq(jobs.type, "email.send"));
    expect(queued.some((j) => (j.payload as { messageId?: string }).messageId === reply.id)).toBe(true);

    // Resolved by the AI, recorded as an event.
    const [resolved] = await db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, t.ticketId), eq(ticketEvents.type, "resolved")));
    expect(resolved).toMatchObject({ actorType: "ai", meta: { resolvedBy: "ai" } });
  });

  it("leaves the same answer as a draft when auto-send is off", async () => {
    await setAutoSend(false);
    const t = await newTicket("Password reset please", "I'm locked out. How do I reset my password?");

    const result = await pipeline.runAiPipeline({ ticketId: t.ticketId, messageId: t.messageId, trigger: "ticket.created" });
    expect(result.status).toBe("done");

    const msgs = await aiMessages(t.ticketId);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ visibility: "internal", direction: "out" });
    expect(msgs[0].bodyText).toContain(`/help/${passwordArticleId}`);

    // Nothing went to the customer: no email job for this ticket's draft, still open.
    const queued = await db.select().from(jobs).where(eq(jobs.type, "email.send"));
    expect(queued.some((j) => (j.payload as { messageId?: string }).messageId === msgs[0].id)).toBe(false);
    const ticket = await loadTicket(t.ticketId);
    expect(ticket.status).toBe("new");
    expect(ticket.resolvedBy).toBeNull();
    expect(ticket.category).toBe("Access");

    // The ticket page shows it in the reply box.
    const detail = await ticketsService.get(systemActor(), { number: t.number });
    expect(detail.draft?.messageId).toBe(msgs[0].id);
  });

  it("triages a broken laptop, hands off with a draft, and suggests a real agent", async () => {
    await setAutoSend(true);
    const t = await newTicket("Laptop screen cracked", "I dropped my laptop and the screen is cracked. I can't work.");

    const result = await pipeline.runAiPipeline({ ticketId: t.ticketId, messageId: t.messageId, trigger: "ticket.created" });
    expect(result.status).toBe("done");

    const ticket = await loadTicket(t.ticketId);
    expect(ticket).toMatchObject({ category: "Hardware", priority: "high", status: "new", aiState: "done" });
    expect(ticket.custom).toMatchObject({ device_type: "laptop" });

    const msgs = await aiMessages(t.ticketId);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].visibility).toBe("internal");
    // AI never assigns (Rule 8); it only suggests, recorded on the draft step.
    expect(ticket.assigneeId).toBeNull();
    const draftRun = (await runsFor(t.ticketId)).find((r) => r.step === "draft");
    expect(JSON.stringify(draftRun?.output)).toContain(agentId);
  });

  it("does nothing new when the same job runs twice", async () => {
    await setAutoSend(true);
    const t = await newTicket("Reset my password", "How do I reset my password?");
    const input = { ticketId: t.ticketId, messageId: t.messageId, trigger: "ticket.created" as const };
    await pipeline.runAiPipeline(input);
    const runsBefore = (await runsFor(t.ticketId)).length;
    const messagesBefore = (await aiMessages(t.ticketId)).length;

    await pipeline.runAiPipeline(input);
    expect((await runsFor(t.ticketId)).length).toBe(runsBefore);
    expect((await aiMessages(t.ticketId)).length).toBe(messagesBefore);
  });

  it("skips quietly when no AI is configured", async () => {
    delete process.env.AI_PROVIDER;
    try {
      const t = await newTicket("Printer jam", "The printer is jammed.");
      const result = await pipeline.runAiPipeline({ ticketId: t.ticketId, messageId: t.messageId, trigger: "ticket.created" });
      expect(result.status).toBe("skipped");
      expect((await loadTicket(t.ticketId)).aiState).toBe("skipped");
      expect(await runsFor(t.ticketId)).toHaveLength(0);
    } finally {
      process.env.AI_PROVIDER = "mock";
    }
  });
});
