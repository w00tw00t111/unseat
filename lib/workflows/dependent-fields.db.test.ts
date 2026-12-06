// Workflows and dependent dropdowns (Make → Model → Color), real Postgres.
// A set_field on a child is checked against the ticket's parent value as it
// is when the action runs: one that doesn't fit fails that action only (it's
// logged on the run), and the rule's other actions still apply.

import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { systemActor, userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { ticketEvents, tickets, users, workflowRuns, workflows } from "@/lib/db/schema";
import { ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

describe("workflows with dependent dropdowns", { timeout: 120_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let workflowSvc: typeof import("@/lib/services/workflows");
  let ticketSvc: typeof import("@/lib/services/tickets");
  let engine: typeof import("./engine");
  let admin: Actor;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-workflow-chain-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.SUPPORT_EMAIL = "help@acme-robotics.example";
    workflowSvc = await import("@/lib/services/workflows");
    ticketSvc = await import("@/lib/services/tickets");
    engine = await import("./engine");
    db = (await import("@/lib/db/client")).getDb();

    const [a] = await db.insert(users).values({ email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" }).returning();
    admin = userActor({ id: a.id, role: "admin" });

    const fields = await import("@/lib/services/fields");
    await fields.save(systemActor(), { label: "Make", type: "dropdown", options: [{ label: "Toyota" }, { label: "Ford" }] });
    await fields.save(systemActor(), {
      label: "Model",
      type: "dropdown",
      dependsOn: "make",
      options: [
        { label: "Corolla", parent: "toyota" },
        { label: "Focus", parent: "ford" },
      ],
    });
    await fields.save(systemActor(), {
      label: "Color",
      type: "dropdown",
      dependsOn: "model",
      options: [
        { label: "Blue", parent: "corolla" },
        { label: "Red", parent: "focus" },
      ],
    });
  }, 180_000);

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
  }, 60_000);

  beforeEach(async () => {
    await db.delete(workflows);
  });

  async function newTicket(subject: string, custom?: Record<string, unknown>) {
    const ticket = await ticketSvc.create(systemActor(), { subject, bodyText: "Details inside.", requesterEmail: "sam@acme-robotics.example" });
    if (custom) await ticketSvc.update(systemActor(), { number: ticket.number, custom });
    const [row] = await db.select().from(tickets).where(eq(tickets.number, ticket.number));
    return row;
  }

  async function runRule(actions: unknown[], ticketId: string) {
    const saved = await workflowSvc.save(admin, {
      name: "Pool cars",
      trigger: "ticket.created",
      conditions: { all: [{ field: "subject", op: "contains", value: "pool car" }] },
      actions,
    } as Parameters<typeof workflowSvc.save>[1]);
    await engine.runWorkflows({ ticketId, trigger: "ticket.created", depth: 0 });
    const [after] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
    const [runRow] = await db.select().from(workflowRuns).where(and(eq(workflowRuns.ticketId, ticketId), eq(workflowRuns.workflowId, saved.id)));
    return {
      custom: after.custom as Record<string, unknown>,
      tags: after.tags,
      applied: runRow.actionsApplied as { type: string; ok: boolean; error?: string }[],
      workflowId: saved.id,
    };
  }

  it("sets a Make and then a Model under it in one rule", async () => {
    const ticket = await newTicket("Pool car booking");
    const result = await runRule(
      [
        { type: "set_field", field: "custom.make", value: "toyota" },
        { type: "set_field", field: "custom.model", value: "corolla" },
      ],
      ticket.id,
    );
    expect(result.applied.map((a) => a.ok)).toEqual([true, true]);
    expect(result.custom).toMatchObject({ make: "toyota", model: "corolla" });
  });

  it("fails a Model that doesn't fit the ticket's Make, logs why, and runs the rest", async () => {
    const ticket = await newTicket("Pool car keys", { make: "ford" });
    const result = await runRule(
      [
        { type: "set_field", field: "custom.model", value: "corolla" },
        { type: "add_tag", tag: "pool-car" },
      ],
      ticket.id,
    );
    expect(result.applied[0]).toMatchObject({ type: "set_field", ok: false });
    expect(result.applied[0].error).toContain("Corolla isn't a Model of Ford");
    expect(result.applied[1]).toMatchObject({ type: "add_tag", ok: true });
    expect(result.custom).toEqual({ make: "ford" });
    expect(result.tags).toEqual(["pool-car"]);
  });

  it("fails a Model when the ticket has no Make yet", async () => {
    const ticket = await newTicket("Pool car damage");
    const result = await runRule([{ type: "set_field", field: "custom.model", value: "focus" }], ticket.id);
    expect(result.applied[0].ok).toBe(false);
    expect(result.applied[0].error).toContain("Choose a Make first");
    expect(result.custom).not.toHaveProperty("model");
  });

  it("changing the Make clears the Model and Color, recorded as the workflow", async () => {
    const ticket = await newTicket("Pool car swap", { make: "ford", model: "focus", color: "red" });
    const result = await runRule([{ type: "set_field", field: "custom.make", value: "toyota" }], ticket.id);
    expect(result.applied[0].ok).toBe(true);
    expect(result.custom).toEqual({ make: "toyota" });
    const cleared = await db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, ticket.id), eq(ticketEvents.type, "custom_field_changed"), eq(ticketEvents.actorType, "workflow")));
    const byField = Object.fromEntries(cleared.map((e) => [e.field, e]));
    expect(byField.model).toMatchObject({ oldValue: "focus", newValue: null, actorId: result.workflowId });
    expect(byField.color).toMatchObject({ oldValue: "red", newValue: null, actorId: result.workflowId });
  });

  it("won't save a rule that sets a Model value the field doesn't have", async () => {
    const err = await workflowSvc
      .save(admin, {
        name: "Bad model",
        trigger: "ticket.created",
        conditions: { all: [] },
        actions: [{ type: "set_field", field: "custom.model", value: "mustang" }],
      } as Parameters<typeof workflowSvc.save>[1])
      .catch((e) => e);
    expect(err).toBeInstanceOf(ValidationFailed);
    expect(Object.keys((err as ValidationFailed).issues)).toEqual(["actions.0"]);
  });
});
