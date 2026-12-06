// Intake's workflow runs against a real Postgres: each run is keyed by the
// inbound message (a retried job never runs a rule twice), and the
// field.changed run after the AI sees what the AI changed, even when the app
// server's clock is ahead of the database's (D80).
//
// The AI pipeline is replaced by a stand-in that changes the priority the way
// the real one does (through the tickets service as the AI actor), so the
// test needs no AI provider.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildEml } from "@/lib/adapters/email/dev-inbound";
import { aiActor, systemActor, userActor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { jobs, messages, tickets, users, workflowRuns } from "@/lib/db/schema";
import { parseEml } from "@/lib/email/parse-eml";
import { createTempDatabase } from "@/test/temp-database";

vi.mock("@/lib/ai/pipeline", () => ({
  runAiPipeline: async ({ ticketId }: { ticketId: string }) => {
    const { getDb } = await import("@/lib/db/client");
    const ticketsService = await import("./tickets");
    const [t] = await getDb().select({ number: tickets.number }).from(tickets).where(eq(tickets.id, ticketId));
    await ticketsService.update(aiActor(), { number: t.number, priority: "urgent" });
    return { status: "done", changedFields: ["priority"] };
  },
}));

const run = promisify(execFile);
const SUPPORT = "help@acme-robotics.example";

describe("intake workflow runs", { timeout: 120_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let intake: typeof import("./intake");

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-intake-wf-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.BLOB_DRIVER = "local";
    process.env.BLOB_LOCAL_DIR = path.join(dataDir, "blob");
    process.env.SUPPORT_EMAIL = SUPPORT;
    intake = await import("./intake");
    db = (await import("@/lib/db/client")).getDb();

    const [admin] = await db.insert(users).values({ email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" }).returning();
    const workflows = await import("./workflows");
    const actor = userActor({ id: admin.id, role: "admin" });
    await workflows.save(actor, {
      name: "Note new tickets",
      trigger: "ticket.created",
      conditions: { all: [] },
      actions: [{ type: "add_note", body: "Seen by the intake rule." }],
    });
    await workflows.save(actor, {
      name: "Tag urgent",
      trigger: "field.changed",
      conditions: { all: [{ field: "priority", op: "changed_to", value: "urgent" }] },
      actions: [{ type: "add_tag", tag: "escalated" }],
    });
  }, 180_000);

  afterAll(async () => {
    vi.useRealTimers();
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  }, 60_000);

  async function receive(from: string, subject: string) {
    const result = await intake.receiveEmail(systemActor(), await parseEml(buildEml({ from, to: SUPPORT, subject, text: "Help." })));
    if (result.status !== "stored") throw new Error(`expected stored, got ${JSON.stringify(result)}`);
    await intake.runTicketJobs(result.ticketId);
    return result;
  }

  it("keys each run by the inbound message, so a retried job never runs a rule twice", async () => {
    const result = await receive("ann@acme-robotics.example", "Printer offline");
    const runs = await db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, result.ticketId));
    // Two ticket.created rules: the built-in "Acknowledge new requests"
    // (migration 0010) and this file's "Note new tickets".
    expect(runs.map((r) => [r.trigger, r.eventKey]).sort()).toEqual([
      ["field.changed", `${result.messageId}:ai`],
      ["ticket.created", result.messageId],
      ["ticket.created", result.messageId],
    ]);
    const acks = () =>
      db.select().from(messages).where(and(eq(messages.ticketId, result.ticketId), eq(messages.direction, "out"), eq(messages.visibility, "public")));
    expect(await acks()).toHaveLength(1);

    // Run the same job again, as the sweep would after a crash.
    const [job] = await db.select().from(jobs).where(and(eq(jobs.type, "ticket.process")));
    await db.update(jobs).set({ status: "pending", runAfter: new Date(0) }).where(eq(jobs.id, job.id));
    await intake.runInboxJob(job.id);
    const notes = await db.select().from(messages).where(and(eq(messages.ticketId, result.ticketId), eq(messages.visibility, "internal")));
    expect(notes).toHaveLength(1);
    expect(await acks()).toHaveLength(1);
    expect(await db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, result.ticketId))).toHaveLength(3);
  });

  it("the post-AI run sees the AI's change even with the app clock ahead of the database", async () => {
    // Only Date is faked: timers and the database driver keep working.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * 60_000 });
    try {
      const result = await receive("ben@acme-robotics.example", "Laptop on fire");
      const [t] = await db.select().from(tickets).where(eq(tickets.id, result.ticketId));
      expect(t.priority).toBe("urgent");
      expect(t.tags).toEqual(["escalated"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
