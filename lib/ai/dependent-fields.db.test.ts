// AI fill for dependent dropdowns (Make → Model → Color), mock provider and
// a real Postgres. The AI may fill a partial chain; a child that doesn't sit
// under its parent is dropped and the reason kept on the triage run; when the
// AI changes a parent, the ticket service clears the children that no longer
// fit and records each one.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemActor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { aiRuns, messages, ticketEvents, tickets } from "@/lib/db/schema";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

describe("AI fill with dependent dropdowns", { timeout: 120_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let pipeline: typeof import("./pipeline");
  let ticketsService: typeof import("@/lib/services/tickets");

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-ai-chain-"));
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
    db = (await import("@/lib/db/client")).getDb();

    // A fleet team's company cars: Make → Model → Color, all AI-fillable.
    const fields = await import("@/lib/services/fields");
    const make = await fields.save(systemActor(), {
      label: "Make",
      type: "dropdown",
      options: [{ label: "Toyota" }, { label: "Ford" }],
      aiFillable: true,
    });
    const model = await fields.save(systemActor(), {
      label: "Model",
      type: "dropdown",
      dependsOn: make.key,
      options: [
        { label: "Corolla", parent: "toyota" },
        { label: "Camry", parent: "toyota" },
        { label: "Focus", parent: "ford" },
      ],
      aiFillable: true,
    });
    await fields.save(systemActor(), {
      label: "Color",
      type: "dropdown",
      dependsOn: model.key,
      options: [
        { label: "Blue", parent: "corolla" },
        { label: "Red", parent: "focus" },
      ],
      aiFillable: true,
    });
  }, 180_000);

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
    delete process.env.AI_PROVIDER;
  }, 60_000);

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

  async function triage(t: { ticketId: string; messageId: string }) {
    const result = await pipeline.runAiPipeline({ ticketId: t.ticketId, messageId: t.messageId, trigger: "ticket.created" });
    expect(result.status).toBe("done");
    const [ticket] = await db.select().from(tickets).where(eq(tickets.id, t.ticketId));
    // The model's raw answer is on the ai_runs row; what was kept and dropped
    // is on the triage step's timeline entry (the glass-box view).
    const [run] = await db
      .select()
      .from(aiRuns)
      .where(and(eq(aiRuns.ticketId, t.ticketId), eq(aiRuns.step, "triage")));
    expect(run.status).toBe("ok");
    const steps = await db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, t.ticketId), eq(ticketEvents.type, "ai_step")));
    const step = steps.find((e) => (e.meta as { step?: string }).step === "triage");
    return { custom: ticket.custom as Record<string, unknown>, logged: step!.meta as { rejectedCustom?: { key: string; reason: string }[] } };
  }

  it("fills a whole chain the email supports", async () => {
    const t = await newTicket("Pool car warning light", "The blue Toyota Corolla shows an engine light.");
    const { custom, logged } = await triage(t);
    expect(custom).toMatchObject({ make: "toyota", model: "corolla", color: "blue" });
    expect(logged.rejectedCustom ?? []).toEqual([]);
  });

  it("keeps a partial chain: a Make with no Model", async () => {
    const t = await newTicket("Pool car booking", "Can I book the Toyota next week?");
    const { custom, logged } = await triage(t);
    expect(custom).toMatchObject({ make: "toyota" });
    expect(custom).not.toHaveProperty("model");
    expect(logged.rejectedCustom ?? []).toEqual([]);
  });

  it("drops a Model that isn't one of the Make's, keeps the Make, and logs why", async () => {
    const t = await newTicket("Pool car tyre", "The Ford Corolla has a flat tyre.");
    const { custom, logged } = await triage(t);
    expect(custom).toMatchObject({ make: "ford" });
    expect(custom).not.toHaveProperty("model");
    expect(logged.rejectedCustom).toContainEqual({ key: "model", reason: "Corolla isn't a Model of Ford" });
  });

  it("checks a Model alone against the Make the ticket already has", async () => {
    const t = await newTicket("Pool car keys", "The keys for the Camry are missing.");
    // A workflow on "ticket created" set the Make before the AI ran.
    await ticketsService.update(systemActor(), { number: t.number, custom: { make: "ford" } });
    const { custom, logged } = await triage(t);
    expect(custom).toMatchObject({ make: "ford" });
    expect(custom).not.toHaveProperty("model");
    expect(logged.rejectedCustom).toContainEqual({ key: "model", reason: "Camry isn't a Model of Ford" });
  });

  it("changing the Make clears the old Model and Color, each with an event from the AI", async () => {
    const t = await newTicket("Pool car service", "It turns out the car for the service is the Toyota.");
    await ticketsService.update(systemActor(), { number: t.number, custom: { make: "ford", model: "focus", color: "red" } });
    const { custom, logged } = await triage(t);
    expect(custom).toMatchObject({ make: "toyota" });
    expect(custom).not.toHaveProperty("model");
    expect(custom).not.toHaveProperty("color");
    expect(logged.rejectedCustom ?? []).toEqual([]);

    const events = await db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, t.ticketId), eq(ticketEvents.type, "custom_field_changed"), eq(ticketEvents.actorType, "ai")));
    const byField = Object.fromEntries(events.map((e) => [e.field, e]));
    expect(byField.make).toMatchObject({ oldValue: "ford", newValue: "toyota" });
    expect(byField.model).toMatchObject({ oldValue: "focus", newValue: null });
    expect(byField.color).toMatchObject({ oldValue: "red", newValue: null });
  });
});
