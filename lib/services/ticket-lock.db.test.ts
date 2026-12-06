// Two transactions on one ticket at the same moment must queue, not
// deadlock (lib/services/ticket-lock.ts). The case that broke: an email reply
// arriving while a workflow was still applying its actions to the ticket.
// Both insert rows that point at the ticket and then lock it; with the wrong
// lock order or strength Postgres kills one of them (40P01).

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildEml } from "@/lib/adapters/email/dev-inbound";
import { systemActor, userActor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { messages, tickets, users, workflowRuns } from "@/lib/db/schema";
import { parseEml } from "@/lib/email/parse-eml";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

describe("concurrent writes to one ticket", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let intake: typeof import("./intake");
  let engine: typeof import("@/lib/workflows/engine");
  let ticketsSvc: typeof import("./tickets");

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-lock-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.BLOB_DRIVER = "local";
    process.env.BLOB_LOCAL_DIR = path.join(dataDir, "blob");
    process.env.SUPPORT_EMAIL = "help@acme-robotics.example";
    intake = await import("./intake");
    engine = await import("@/lib/workflows/engine");
    ticketsSvc = await import("./tickets");
    db = (await import("@/lib/db/client")).getDb();

    // A rule that touches the ticket the way the e2e one did: fields, a tag,
    // an internal note, and a priority change (which recomputes the SLA).
    const [admin] = await db.insert(users).values({ email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" }).returning();
    const workflows = await import("./workflows");
    await workflows.save(userActor({ id: admin.id, role: "admin" }), {
      name: "Triage laptop replies",
      trigger: "reply.received",
      conditions: { all: [{ field: "subject", op: "contains", value: "laptop" }] },
      actions: [
        { type: "set_field", field: "category", value: "Hardware" },
        { type: "add_tag", tag: "laptop" },
        { type: "add_note", body: "Laptop reply received." },
        { type: "set_field", field: "priority", value: "high" },
      ],
    });
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("an email reply and a workflow on the same ticket both land, every time", async () => {
    const first = await intake.receiveEmail(
      systemActor(),
      await parseEml(buildEml({ from: "lia@acme-robotics.example", subject: "Laptop won't boot", text: "Black screen." })),
    );
    if (first.status !== "stored") throw new Error(JSON.stringify(first));
    const { ticketId, ticketNumber } = first;

    const ITERATIONS = 8;
    for (let i = 0; i < ITERATIONS; i++) {
      // Reset what the rule changes, so every round really writes.
      await ticketsSvc.update(systemActor(), { number: ticketNumber, priority: "normal", category: null });
      const email = await parseEml(
        buildEml({ from: "lia@acme-robotics.example", subject: `Re: Laptop won't boot [#${ticketNumber}]`, text: `Still black, try ${i}`, messageId: `<lia-${i}@acme-robotics.example>` }),
      );
      const [reply] = await Promise.all([
        intake.receiveEmail(systemActor(), email),
        engine.runWorkflows({ ticketId, trigger: "reply.received", depth: 0, eventKey: `lock-test-${i}` }),
      ]);
      expect(reply).toMatchObject({ status: "stored", ticketId });
    }

    // Every reply and every rule run committed.
    const replies = await db.select().from(messages).where(and(eq(messages.ticketId, ticketId), eq(messages.direction, "in")));
    expect(replies).toHaveLength(ITERATIONS + 1);
    const runs = await db.select().from(workflowRuns).where(and(eq(workflowRuns.ticketId, ticketId), eq(workflowRuns.matched, true)));
    expect(runs.filter((r) => r.eventKey?.startsWith("lock-test-"))).toHaveLength(ITERATIONS);
    const notes = await db.select().from(messages).where(and(eq(messages.ticketId, ticketId), eq(messages.visibility, "internal")));
    expect(notes.length).toBeGreaterThanOrEqual(ITERATIONS);
    const [ticket] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
    expect(ticket).toMatchObject({ priority: "high", category: "Hardware" });
    expect(ticket.tags).toContain("laptop");
  });
});
