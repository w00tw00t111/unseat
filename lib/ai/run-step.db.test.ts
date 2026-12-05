// One AI step on its own (the workflow action "Run an AI step"), against a
// real Postgres with the keyless mock provider (AI_PROVIDER=mock).

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemActor, userActor, workflowActor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { aiRuns, jobs, messages, ticketEvents, tickets, users, workflowRuns } from "@/lib/db/schema";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const WORKFLOW = workflowActor("00000000-0000-4000-8000-0000000000f1");

describe("runAiStep (mock provider, real database)", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let runStep: typeof import("./run-step");
  let ticketsService: typeof import("@/lib/services/tickets");

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-ai-step-"));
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
    runStep = await import("./run-step");
    ticketsService = await import("@/lib/services/tickets");
    db = (await import("@/lib/db/client")).getDb();

    await (await import("@/lib/services/kb")).seedDemoArticles(systemActor());
    const fields = await import("@/lib/services/fields");
    await fields.save(systemActor(), {
      label: "Device type",
      type: "dropdown",
      options: [{ label: "Laptop" }, { label: "Phone" }],
      aiFillable: true,
    });
    // Not AI-fillable: the AI must never set it, even though "Laptop" matches the email.
    await fields.save(systemActor(), {
      label: "Asset class",
      type: "dropdown",
      options: [{ label: "Laptop" }, { label: "Server" }],
      aiFillable: false,
    });
    await db.insert(users).values({ email: "sam@acme-robotics.example", name: "Sam Rivera", role: "agent" });
  });

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
    delete process.env.AI_PROVIDER;
  });

  async function newTicket(subject: string, bodyText: string) {
    const dto = await ticketsService.create(systemActor(), {
      subject,
      bodyText,
      requesterEmail: "jordan@customer.example",
      requesterName: "Jordan Lee",
    });
    const [row] = await db.select().from(tickets).where(eq(tickets.number, dto.number));
    return row;
  }
  const load = async (id: string) => (await db.select().from(tickets).where(eq(tickets.id, id)))[0];
  const runsFor = (id: string) => db.select().from(aiRuns).where(eq(aiRuns.ticketId, id));
  const stepEvents = (id: string) =>
    db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, id), eq(ticketEvents.type, "ai_step")));
  const aiMessages = (id: string) =>
    db
      .select()
      .from(messages)
      .where(and(eq(messages.ticketId, id), eq(messages.authorType, "ai")));

  it("triage sets only the allowed fields, logs the step, and leaves ai_state as it was", async () => {
    const t = await newTicket("Laptop screen cracked", "I dropped my laptop and the screen is cracked. I can't work.");
    const before = t.aiState;

    const result = await runStep.runAiStep({ ticketId: t.id, step: "triage", actor: WORKFLOW });
    expect(result).toMatchObject({ status: "done", step: "triage", alreadyDone: false });
    expect(result.changedFields).toEqual(expect.arrayContaining(["category", "priority", "custom.device_type"]));

    const after = await load(t.id);
    expect(after.category).toBe("Hardware");
    expect(after.custom).toMatchObject({ device_type: "laptop" });
    expect(after.custom).not.toHaveProperty("asset_class"); // Rule 8: not AI-fillable
    expect(after.aiState).toBe(before);

    const runs = await runsFor(t.id);
    expect(runs.map((r) => r.step)).toEqual(["triage"]);
    expect(runs[0]).toMatchObject({ provider: "mock", status: "ok" });
    const [event] = await stepEvents(t.id);
    expect(event.actorType).toBe("ai");
    expect(event.meta).toMatchObject({ step: "triage", status: "ok", via: "run_ai_step", requestedBy: { type: "workflow", id: WORKFLOW.id } });

    // The field changes themselves are recorded as the AI's (Rule 6).
    const changes = await db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, t.id), eq(ticketEvents.type, "field_changed"), eq(ticketEvents.field, "category")));
    expect(changes[0]?.actorType).toBe("ai");
  });

  it("summarize updates only the summary", async () => {
    const t = await newTicket("VPN drops", "Since Monday the VPN disconnects every five minutes when I work from home.");
    const result = await runStep.runAiStep({ ticketId: t.id, step: "summarize", actor: WORKFLOW });
    expect(result).toMatchObject({ status: "done", changedFields: [] });
    const after = await load(t.id);
    expect(after.summary).toBeTruthy();
    expect(after.category).toBeNull();
    expect(after.priority).toBe(t.priority);
    expect((await runsFor(t.id)).map((r) => r.step)).toEqual(["summary"]);
  });

  it("draft writes an internal draft and never sends anything", async () => {
    const t = await newTicket("Forgot my password", "Hi, I forgot my password and can't log in. How do I reset it?");
    const result = await runStep.runAiStep({ ticketId: t.id, step: "draft", actor: WORKFLOW });
    expect(result.status).toBe("done");

    const msgs = await aiMessages(t.id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ visibility: "internal", direction: "out" });
    const queued = await db.select().from(jobs).where(eq(jobs.type, "email.send"));
    expect(queued.some((j) => (j.payload as { messageId?: string }).messageId === msgs[0].id)).toBe(false);
    const after = await load(t.id);
    expect(after.status).toBe("new");
    expect(after.firstResponseAt).toBeNull();
    expect((await runsFor(t.id)).map((r) => r.step).sort()).toEqual(["draft", "kb_search"]);

    // Asked again (no event key), it drafts again: a workflow may want a fresh one.
    await runStep.runAiStep({ ticketId: t.id, step: "draft", actor: WORKFLOW });
    expect(await aiMessages(t.id)).toHaveLength(2);
  });

  it("runs once per event key", async () => {
    const t = await newTicket("Phone won't sync mail", "My phone stopped syncing email yesterday.");
    const first = await runStep.runAiStep({ ticketId: t.id, step: "triage", actor: WORKFLOW, eventKey: "evt-1" });
    const second = await runStep.runAiStep({ ticketId: t.id, step: "triage", actor: WORKFLOW, eventKey: "evt-1" });
    expect(first.alreadyDone).toBe(false);
    expect(second).toMatchObject({ status: "done", alreadyDone: true, changedFields: first.changedFields });
    expect(await runsFor(t.id)).toHaveLength(1);

    // A different key is a different request.
    await runStep.runAiStep({ ticketId: t.id, step: "triage", actor: WORKFLOW, eventKey: "evt-2" });
    expect(await runsFor(t.id)).toHaveLength(2);
  });

  it("returns busy while the AI is working the ticket, and skipped for an unknown ticket", async () => {
    const t = await newTicket("Printer offline", "The 3rd floor printer says offline.");
    await db.update(tickets).set({ aiState: "running", updatedAt: new Date() }).where(eq(tickets.id, t.id));
    expect(await runStep.runAiStep({ ticketId: t.id, step: "summarize", actor: WORKFLOW })).toMatchObject({ status: "busy" });
    expect(await runsFor(t.id)).toHaveLength(0);
    expect((await load(t.id)).aiState).toBe("running"); // the other run's claim is untouched

    expect(
      await runStep.runAiStep({ ticketId: "00000000-0000-4000-8000-00000000dead", step: "summarize", actor: WORKFLOW }),
    ).toMatchObject({ status: "skipped" });
  });

  it("skips without an AI provider and leaves the ticket alone", async () => {
    const t = await newTicket("Keyboard sticky", "Some keys on my keyboard stick.");
    process.env.AI_PROVIDER = "none";
    try {
      const result = await runStep.runAiStep({ ticketId: t.id, step: "triage", actor: WORKFLOW });
      expect(result).toMatchObject({ status: "skipped", changedFields: [] });
    } finally {
      process.env.AI_PROVIDER = "mock";
    }
    const after = await load(t.id);
    expect(after.aiState).toBe(t.aiState);
    expect(await runsFor(t.id)).toHaveLength(0);
  });

  describe("as an ai.step job", () => {
    const WORKFLOW_ID = WORKFLOW.id!;
    const job = (ticketId: string, step: "triage" | "summarize" | "draft", eventKey: string, requestedById = WORKFLOW_ID, depth = 0) => ({
      ticketId,
      step,
      eventKey,
      requestedBy: { type: "workflow" as const, id: requestedById },
      depth,
    });

    it("queues one job per ticket, step and event, inside the caller's transaction", async () => {
      const { enqueueAiStep, AI_STEP_JOB } = await import("./step-job");
      const t = await newTicket("Monitor flickers", "My external monitor flickers all day.");
      const payload = job(t.id, "triage", "wf-evt-1");
      const first = await db.transaction((tx) => enqueueAiStep(tx, payload));
      const second = await db.transaction((tx) => enqueueAiStep(tx, payload));
      expect([first, second]).toEqual([true, false]);
      const queued = await db.select().from(jobs).where(eq(jobs.type, AI_STEP_JOB));
      const mine = queued.filter((j) => (j.payload as { ticketId: string }).ticketId === t.id);
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ status: "pending", attempts: 0, idempotencyKey: `ai-step:${t.id}:triage:wf-evt-1` });
      expect(mine[0].payload).toMatchObject({ depth: 0 });

      // A rolled-back transaction queues nothing.
      await db
        .transaction(async (tx) => {
          await enqueueAiStep(tx, job(t.id, "triage", "wf-evt-rollback"));
          throw new Error("rule failed");
        })
        .catch(() => {});
      expect(await db.select().from(jobs).where(eq(jobs.idempotencyKey, `ai-step:${t.id}:triage:wf-evt-rollback`))).toHaveLength(0);
    });

    it("runs the step as the workflow, and reports busy (not a failure) while the AI is working", async () => {
      const { runAiStepJob } = await import("./step-job");
      const t = await newTicket("Laptop fan loud", "My laptop fan is very loud and the laptop gets hot.");
      const payload = job(t.id, "triage", "wf-evt-2");

      await db.update(tickets).set({ aiState: "running", updatedAt: new Date() }).where(eq(tickets.id, t.id));
      await expect(runAiStepJob(payload)).resolves.toBe("busy");
      expect(await runsFor(t.id)).toHaveLength(0);

      await db.update(tickets).set({ aiState: "pending" }).where(eq(tickets.id, t.id));
      await expect(runAiStepJob(payload)).resolves.toBe("done");
      await expect(runAiStepJob(payload)).resolves.toBe("done"); // a repeat doesn't call the model again
      expect(await runsFor(t.id)).toHaveLength(1);
      expect((await load(t.id)).category).toBe("Hardware");
      const [event] = await stepEvents(t.id);
      expect(event.meta).toMatchObject({ requestedBy: { type: "workflow", id: WORKFLOW_ID } });

      await expect(runAiStepJob({ ...payload, requestedBy: { type: "user", id: WORKFLOW_ID } })).rejects.toThrow();
      await expect(runAiStepJob({ ...payload, depth: undefined })).rejects.toThrow();
    });

    it("fires field.changed workflows one level deeper, but not the rule that asked", async () => {
      const { runAiStepJob } = await import("./step-job");
      const workflows = await import("@/lib/services/workflows");
      const hardware = await workflows.save(systemActor(), {
        name: "Tag hardware the AI found",
        enabled: true,
        trigger: "field.changed",
        conditions: { all: [{ field: "category", op: "changed_to", value: "Hardware" }] },
        actions: [{ type: "add_tag", tag: "ai-hardware" }],
        stopProcessing: false,
      });
      // The rule that queued the step: it would match its own step's changes.
      const asker = await workflows.save(systemActor(), {
        name: "Ask the AI to triage",
        enabled: true,
        trigger: "field.changed",
        conditions: { all: [] },
        actions: [{ type: "add_tag", tag: "asker-fired" }],
        stopProcessing: false,
      });

      const t = await newTicket("Keyboard broken", "Coffee spilled on my laptop keyboard and it's broken.");
      await expect(runAiStepJob(job(t.id, "triage", "wf-evt-cascade", asker.id, 1))).resolves.toBe("done");

      const after = await load(t.id);
      expect(after.category).toBe("Hardware");
      expect(after.tags).toEqual(["ai-hardware"]);
      const runs = await db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, t.id));
      expect(runs.find((r) => r.workflowId === hardware.id)).toMatchObject({ matched: true, depth: 2 });
      expect(runs.some((r) => r.workflowId === asker.id)).toBe(false);

      // Running the job again changes nothing more (same event key).
      await runAiStepJob(job(t.id, "triage", "wf-evt-cascade", asker.id, 1));
      expect((await load(t.id)).tags).toEqual(["ai-hardware"]);
      expect(await db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, t.id))).toHaveLength(runs.length);

      // At the depth cap nothing fires.
      const capped = await newTicket("Screen cracked", "I dropped my laptop and the screen is cracked.");
      await runAiStepJob(job(capped.id, "triage", "wf-evt-capped", asker.id, 2));
      expect((await load(capped.id)).category).toBe("Hardware");
      expect((await load(capped.id)).tags).toEqual([]);

      await workflows.setEnabled(systemActor(), { id: hardware.id, enabled: false });
      await workflows.setEnabled(systemActor(), { id: asker.id, enabled: false });
    });

    it("stays pending, without using an attempt, when the job runner finds the AI busy", async (ctx) => {
      const { enqueueAiStep, AI_STEP_JOB } = await import("./step-job");
      const intake = await import("@/lib/services/intake");
      // The job runner (lib/services/intake.ts) picks up "ai.step" once Inbox registers it.
      if (!(intake.INBOX_JOB_TYPES as readonly string[]).includes(AI_STEP_JOB)) ctx.skip();

      const t = await newTicket("Dock not charging", "My dock stopped charging the laptop.");
      await db.transaction((tx) => enqueueAiStep(tx, job(t.id, "summarize", "wf-evt-3")));
      const [queued] = await db.select().from(jobs).where(eq(jobs.idempotencyKey, `ai-step:${t.id}:summarize:wf-evt-3`));
      await db.update(tickets).set({ aiState: "running", updatedAt: new Date() }).where(eq(tickets.id, t.id));

      expect(await intake.runInboxJob(queued.id)).toBe("busy");
      const [after] = await db.select().from(jobs).where(eq(jobs.id, queued.id));
      expect(after).toMatchObject({ status: "pending", attempts: 0 });
      expect(after.runAfter.getTime()).toBeGreaterThan(Date.now());

      await db.update(tickets).set({ aiState: "pending" }).where(eq(tickets.id, t.id));
      await db.update(jobs).set({ runAfter: new Date() }).where(eq(jobs.id, queued.id));
      expect(await intake.runInboxJob(queued.id)).toBe("done");
      expect((await load(t.id)).summary).toBeTruthy();
    });
  });

  it("refuses actors without permission", async () => {
    const t = await newTicket("Access request", "I need access to the payroll app.");
    const [requester] = await db.select().from(users).where(eq(users.email, "jordan@customer.example"));
    await expect(
      runStep.runAiStep({ ticketId: t.id, step: "draft", actor: userActor({ id: requester.id, role: "requester" }) }),
    ).rejects.toMatchObject({ name: "Forbidden" });
  });
});
