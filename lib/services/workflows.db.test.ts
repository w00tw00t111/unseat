// Workflows against a real Postgres (Step 10): rules save only when they make
// sense, the engine runs them in order through the tickets service, every run
// is logged (workflow_runs + the ticket timeline), cascades stop, and the
// same event never runs a rule twice.

import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { systemActor, userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { adminEvents, fieldDefinitions, jobs, messages, teamMembers, ticketEvents, tickets, users, workflowRuns, workflows } from "@/lib/db/schema";
import { Forbidden, ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

// Generous timeouts: the full DB suite runs many files at once against one
// Postgres server, and creating + migrating a database is slow under that load.
describe("workflows", { timeout: 120_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let svc: typeof import("./workflows");
  let ticketSvc: typeof import("./tickets");
  let engine: typeof import("@/lib/workflows/engine");
  let admin: Actor;
  let agent: Actor;
  let agentId: string;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-workflows-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.SUPPORT_EMAIL = "help@acme-robotics.example";
    svc = await import("./workflows");
    ticketSvc = await import("./tickets");
    engine = await import("@/lib/workflows/engine");
    db = (await import("@/lib/db/client")).getDb();

    const [a, b] = await db
      .insert(users)
      .values([
        { email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" },
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
      ])
      .returning();
    admin = userActor({ id: a.id, role: "admin" });
    agent = userActor({ id: b.id, role: "agent" });
    agentId = b.id;
    // Kim works the default department, where new tickets land (as an invited agent would).
    await db.insert(teamMembers).values({ teamId: "00000000-0000-4000-8000-00000000c001", userId: b.id });

    await db.insert(fieldDefinitions).values([
      {
        key: "device_type",
        label: "Device type",
        type: "dropdown",
        options: [
          { value: "laptop", label: "Laptop" },
          { value: "phone", label: "Phone" },
        ],
        requiredToResolve: true,
      },
      { key: "seats", label: "Seats", type: "number" },
      { key: "legacy", label: "Legacy", type: "text", archivedAt: new Date() },
    ]);
  }, 180_000);

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
  }, 60_000);

  // Each test starts with no rules, so they can't affect each other.
  beforeEach(async () => {
    await db.delete(workflows);
  });

  async function newTicket(subject: string, email = "sam@acme-robotics.example") {
    const ticket = await ticketSvc.create(systemActor(), { subject, bodyText: "Details inside.", requesterEmail: email });
    const [row] = await db.select().from(tickets).where(eq(tickets.number, ticket.number));
    return row;
  }

  const rule = (overrides: Record<string, unknown> = {}) => ({
    name: "Route VPN issues",
    trigger: "ticket.created" as const,
    conditions: { all: [{ field: "subject", op: "contains" as const, value: "vpn" }] },
    actions: [{ type: "set_field" as const, field: "priority", value: "high" }],
    ...overrides,
  });

  async function runsFor(ticketId: string) {
    return db.select().from(workflowRuns).where(eq(workflowRuns.ticketId, ticketId));
  }

  async function eventsFor(ticketId: string, type?: string) {
    const rows = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, ticketId));
    return type ? rows.filter((r) => r.type === type) : rows;
  }

  describe("saving rules", () => {
    it("only admins manage workflows", async () => {
      await expect(svc.list(agent)).rejects.toBeInstanceOf(Forbidden);
      await expect(svc.save(agent, rule())).rejects.toBeInstanceOf(Forbidden);
    });

    it("rejects rules that don't make sense, saying where", async () => {
      const err = await svc
        .save(admin, {
          name: "Broken",
          trigger: "ticket.created",
          conditions: { all: [{ field: "custom.nope", op: "eq", value: "x" }, { field: "priority", op: "contains", value: "hi" }] },
          actions: [
            { type: "set_field", field: "custom.device_type", value: "tablet" },
            { type: "set_field", field: "custom.legacy", value: "x" },
            { type: "assign", agent_id: "11111111-1111-4111-8111-111111111111" },
            { type: "run_ai_step", step: "triage" }, // fine: AI steps are queued as jobs
          ],
        })
        .catch((e) => e);
      expect(err).toBeInstanceOf(ValidationFailed);
      expect(Object.keys((err as ValidationFailed).issues).sort()).toEqual([
        "actions.0",
        "actions.1",
        "actions.2",
        "conditions.all.0",
        "conditions.all.1",
      ]);
    });

    it("creates rules last, updates in place, and audits every change", async () => {
      const first = await svc.save(admin, rule({ name: "First" }));
      const second = await svc.save(admin, rule({ name: "Second" }));
      expect([first.position, second.position]).toEqual([0, 1]);

      const updated = await svc.save(admin, { ...rule({ name: "First, renamed" }), id: first.id });
      expect(updated.position).toBe(0);
      await svc.setEnabled(admin, { id: second.id, enabled: false });
      const reordered = await svc.reorder(admin, { ids: [second.id] });
      expect(reordered.map((w) => w.name)).toEqual(["Second", "First, renamed"]);
      await svc.remove(admin, { id: second.id });
      expect((await svc.list(admin)).map((w) => w.name)).toEqual(["First, renamed"]);

      const audit = await db.select().from(adminEvents).where(eq(adminEvents.entity, "workflow"));
      expect(audit.map((e) => e.type)).toEqual([
        "workflow_created",
        "workflow_created",
        "workflow_updated",
        "workflow_disabled",
        "workflows_reordered",
        "workflow_deleted",
      ]);
      const deleted = audit.find((e) => e.type === "workflow_deleted")!;
      expect((deleted.oldValue as { name: string }).name).toBe("Second");
    });
  });

  describe("loadTicketFacts", () => {
    it("exposes built-in and custom values under condition field names", async () => {
      const ticket = await newTicket("Facts check");
      await ticketSvc.update(agent, { number: ticket.number, custom: { device_type: "phone", seats: 3 }, tags: ["vip"] });
      const facts = await svc.loadTicketFacts(ticket.id);
      expect(facts.values).toMatchObject({
        subject: "Facts check",
        status: "new",
        priority: "normal",
        tags: ["vip"],
        requester_email: "sam@acme-robotics.example",
        "custom.device_type": "phone",
        "custom.seats": 3,
      });
      expect(facts.catalog["custom.seats"].type).toBe("number");
      expect(facts.catalog["custom.legacy"].archived).toBe(true);
    });
  });

  describe("the engine", () => {
    it("runs a matching rule as the workflow and logs it on the timeline", async () => {
      const saved = await svc.save(
        admin,
        rule({
          actions: [
            { type: "set_field", field: "priority", value: "high" },
            { type: "assign", agent_id: agentId },
            { type: "add_tag", tag: "network" },
            { type: "add_note", body: "Routed #{{ticket.number}} for {{requester.email}}." },
          ],
        }),
      );
      await svc.save(admin, rule({ name: "Printers", conditions: { all: [{ field: "subject", op: "contains", value: "printer" }] } }));

      const ticket = await newTicket("VPN drops every hour");
      const result = await engine.runWorkflows({ ticketId: ticket.id, trigger: "ticket.created", depth: 0 });
      expect(result.changedFields.sort()).toEqual(["assignee", "priority", "tags"]);

      const [after] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
      expect(after).toMatchObject({ priority: "high", assigneeId: agentId, tags: ["network"] });

      // Changes are recorded as the workflow (Rule 6).
      const priorityEvent = (await eventsFor(ticket.id, "field_changed")).find((e) => e.field === "priority")!;
      expect(priorityEvent).toMatchObject({ actorType: "workflow", actorId: saved.id });
      const [note] = await db.select().from(messages).where(and(eq(messages.ticketId, ticket.id), eq(messages.visibility, "internal")));
      expect(note.bodyText).toBe(`Routed #${ticket.number} for sam@acme-robotics.example.`);

      // One timeline entry for the match; the non-matching rule only has a run row.
      const ran = await eventsFor(ticket.id, "workflow_ran");
      expect(ran).toHaveLength(1);
      expect(ran[0].meta).toMatchObject({ workflowId: saved.id, name: "Route VPN issues", trigger: "ticket.created", depth: 0 });
      const runs = await runsFor(ticket.id);
      expect(runs.map((r) => r.matched).sort()).toEqual([false, true]);
      expect(runs.find((r) => r.matched)!.actionsApplied).toHaveLength(4);
    });

    it("stop_processing ends the run after that rule", async () => {
      await svc.save(admin, rule({ name: "Stops", stopProcessing: true, actions: [{ type: "add_tag", tag: "first" }] }));
      await svc.save(admin, rule({ name: "Never", actions: [{ type: "add_tag", tag: "second" }] }));
      const ticket = await newTicket("VPN again");
      await engine.runWorkflows({ ticketId: ticket.id, trigger: "ticket.created", depth: 0 });
      const [after] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
      expect(after.tags).toEqual(["first"]);
    });

    it("a failing action is logged and the others still run", async () => {
      // Resolving needs Device type (required to resolve), so this action fails.
      await svc.save(
        admin,
        rule({
          actions: [
            { type: "set_field", field: "status", value: "resolved" },
            { type: "add_tag", tag: "tried" },
          ],
        }),
      );
      const ticket = await newTicket("VPN broken");
      await engine.runWorkflows({ ticketId: ticket.id, trigger: "ticket.created", depth: 0 });
      const [after] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
      expect(after).toMatchObject({ status: "new", tags: ["tried"] });
      const [runRow] = (await runsFor(ticket.id)).filter((r) => r.matched);
      expect(runRow.error).toContain("set_field");
    });

    it("changes cascade to field.changed rules, and a rule never retriggers itself", async () => {
      await svc.save(admin, rule({ name: "Set device", actions: [{ type: "set_field", field: "custom.device_type", value: "laptop" }] }));
      await svc.save(
        admin,
        rule({
          name: "Laptops are hardware",
          trigger: "field.changed",
          conditions: { all: [{ field: "custom.device_type", op: "changed_to", value: "laptop" }] },
          actions: [{ type: "add_tag", tag: "hardware" }],
        }),
      );
      // Matches every field change and changes priority: without the guard it would fire on its own change.
      await svc.save(
        admin,
        rule({
          name: "Bump on any change",
          trigger: "field.changed",
          conditions: { all: [] },
          actions: [{ type: "set_field", field: "priority", value: "urgent" }],
        }),
      );

      const ticket = await newTicket("VPN on my laptop");
      await engine.runWorkflows({ ticketId: ticket.id, trigger: "ticket.created", depth: 0 });
      const [after] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
      expect(after.tags).toEqual(["hardware"]);
      expect(after.priority).toBe("urgent");

      const ran = await eventsFor(ticket.id, "workflow_ran");
      const byName = (name: string) => ran.filter((e) => (e.meta as { name: string }).name === name);
      expect(byName("Laptops are hardware").map((e) => (e.meta as { depth: number }).depth)).toEqual([1]);
      // Ran once at depth 1 (on Set device's change), never on its own priority change.
      expect(byName("Bump on any change")).toHaveLength(1);
    });

    it("stops at depth 3", async () => {
      await svc.save(admin, rule({ trigger: "field.changed", conditions: { all: [] }, actions: [{ type: "add_tag", tag: "deep" }] }));
      const ticket = await newTicket("Depth check");
      await engine.runWorkflows({ ticketId: ticket.id, trigger: "field.changed", depth: 3 });
      expect(await runsFor(ticket.id)).toHaveLength(0);
    });

    it("the same event never runs a rule twice (safe to call twice)", async () => {
      await svc.save(admin, rule({ actions: [{ type: "add_note", body: "Only once." }] }));
      const ticket = await newTicket("VPN duplicate");
      const input = { ticketId: ticket.id, trigger: "ticket.created" as const, depth: 0, eventKey: "message:abc" };
      await engine.runWorkflows(input);
      await engine.runWorkflows(input);
      const notes = await db.select().from(messages).where(and(eq(messages.ticketId, ticket.id), eq(messages.visibility, "internal")));
      expect(notes).toHaveLength(1);
      expect(await runsFor(ticket.id)).toHaveLength(1);
    });

    it("an unexpected failure rolls the whole rule back, run row included, and a retry runs it", async () => {
      // Make adding an internal note fail inside the database, the way a lost
      // connection or a bug would (not a typed service error).
      await db.execute(sql`
        create or replace function test_fail_note() returns trigger language plpgsql as $$
        begin raise exception 'database went away'; end $$`);
      await db.execute(sql`create trigger test_fail_note before insert on messages for each row
        when (new.body_text = 'Boom.') execute function test_fail_note()`);
      try {
        await svc.save(admin, rule({ actions: [{ type: "add_tag", tag: "first" }, { type: "add_note", body: "Boom." }] }));
        const ticket = await newTicket("VPN rollback");
        const input = { ticketId: ticket.id, trigger: "ticket.created" as const, depth: 0, eventKey: "message:rollback" };
        const err = (await engine.runWorkflows(input).catch((e: unknown) => e)) as Error & { cause?: Error };
        expect(err).toBeInstanceOf(Error);
        expect(err.cause?.message ?? err.message).toContain("database went away");

        // Nothing from the rule survived: no tag, no run row, no timeline entry.
        const [after] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
        expect(after.tags).toEqual([]);
        expect(await runsFor(ticket.id)).toHaveLength(0);
        expect(await eventsFor(ticket.id, "workflow_ran")).toHaveLength(0);

        // The cause goes away; the job runner calls again with the same event.
        await db.execute(sql`drop trigger test_fail_note on messages`);
        await engine.runWorkflows(input);
        const [retried] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
        expect(retried.tags).toEqual(["first"]);
        expect(await runsFor(ticket.id)).toHaveLength(1);
        expect(await eventsFor(ticket.id, "workflow_ran")).toHaveLength(1);
      } finally {
        await db.execute(sql`drop trigger if exists test_fail_note on messages`);
        await db.execute(sql`drop function if exists test_fail_note()`);
      }
    });

    it("keeps every tag when one rule adds several", async () => {
      await svc.save(admin, rule({ actions: [{ type: "add_tag", tag: "network" }, { type: "add_tag", tag: "remote" }] }));
      const ticket = await newTicket("VPN tags");
      await engine.runWorkflows({ ticketId: ticket.id, trigger: "ticket.created", depth: 0 });
      const [after] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
      expect(after.tags).toEqual(["network", "remote"]);
    });

    it("AI steps are queued as jobs inside the rule, never run inline", async () => {
      const saved = await svc.save(admin, rule({ actions: [{ type: "run_ai_step", step: "summarize" }] }));
      const ticket = await newTicket("VPN summary please");
      await engine.runWorkflows({ ticketId: ticket.id, trigger: "ticket.created", depth: 1, eventKey: "message:ai" });

      const queued = (await db.select().from(jobs).where(eq(jobs.type, "ai.step"))).filter(
        (j) => (j.payload as { ticketId?: string }).ticketId === ticket.id,
      );
      expect(queued).toHaveLength(1);
      expect(queued[0].payload).toMatchObject({
        step: "summarize",
        depth: 1,
        eventKey: `message:ai:${saved.id}:0`,
        requestedBy: { type: "workflow", id: saved.id },
      });
      const [ran] = await eventsFor(ticket.id, "workflow_ran");
      expect((ran.meta as { actions: unknown[] }).actions).toEqual([{ type: "run_ai_step", ok: true, detail: "summarize queued" }]);
    });

    it("reply templates are queued as email jobs, never sent inline", async () => {
      await svc.save(admin, rule({ actions: [{ type: "send_reply_template", body: "Hi {{requester.name}}, we're on #{{ticket.number}}." }] }));
      const ticket = await newTicket("VPN help please", "pat@acme-robotics.example");
      await engine.runWorkflows({ ticketId: ticket.id, trigger: "ticket.created", depth: 0 });
      const [reply] = await db.select().from(messages).where(and(eq(messages.ticketId, ticket.id), eq(messages.visibility, "public"), eq(messages.direction, "out")));
      expect(reply.authorType).toBe("system");
      expect(reply.bodyText).toContain(`#${ticket.number}`);
      const queued = await db.select().from(jobs).where(eq(jobs.type, "email.send"));
      expect(queued.some((j) => (j.payload as { messageId?: string }).messageId === reply.id)).toBe(true);
    });

    it("rebuilds changes from events when given `since`", async () => {
      await svc.save(
        admin,
        rule({
          trigger: "field.changed",
          conditions: { all: [{ field: "priority", op: "changed_to", value: "urgent" }] },
          actions: [{ type: "add_tag", tag: "escalated" }],
        }),
      );
      const ticket = await newTicket("Since check");
      const since = new Date();
      await ticketSvc.update(agent, { number: ticket.number, priority: "urgent" });
      await engine.runWorkflows({ ticketId: ticket.id, trigger: "field.changed", depth: 1, since });
      const [after] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
      expect(after.tags).toEqual(["escalated"]);
    });

    it("runWorkflowJob runs a queued run", async () => {
      await svc.save(admin, rule({ trigger: "ticket.updated", conditions: { all: [] }, actions: [{ type: "add_tag", tag: "touched" }] }));
      const ticket = await newTicket("Job check");
      await engine.runWorkflowJob({ ticketId: ticket.id, trigger: "ticket.updated", eventKey: "edit:1" });
      const [after] = await db.select().from(tickets).where(eq(tickets.id, ticket.id));
      expect(after.tags).toEqual(["touched"]);
    });
  });

  describe("sample data", () => {
    it("seeds one rule and routes the sample VPN ticket with it, once", async () => {
      const fieldsSvc = await import("./fields");
      await fieldsSvc.seedDemoFields(systemActor());
      await ticketSvc.seedDemoTickets(systemActor());
      await (await import("./reports-demo")).seedDemoHistory(systemActor());
      const first = await svc.seedDemoWorkflows(systemActor());
      expect(first.created).toBe(1);
      expect(first.routed).toBeGreaterThanOrEqual(1);

      const [vpn] = await db.select().from(tickets).where(eq(tickets.subject, "VPN drops every few minutes from home"));
      expect(vpn.tags).toContain("network");
      expect(await eventsFor(vpn.id, "workflow_ran")).toHaveLength(1);

      // The backdated report history is left alone.
      const historyRuns = await db
        .select({ id: workflowRuns.id })
        .from(workflowRuns)
        .innerJoin(tickets, eq(tickets.id, workflowRuns.ticketId))
        .where(sql`'demo-history' = any(${tickets.tags})`);
      expect(historyRuns).toHaveLength(0);

      expect(await svc.seedDemoWorkflows(systemActor())).toEqual({ created: 0, routed: 0 });
    });
  });

  describe("dry run", () => {
    it("lists which recent tickets would match, changing nothing", async () => {
      const vpn = await newTicket("Dry run: VPN is slow");
      await newTicket("Dry run: printer jam");
      const before = await db.select().from(ticketEvents);
      const result = await svc.dryRun(admin, { conditions: { all: [{ field: "subject", op: "contains", value: "dry run: vpn" }] } });
      expect(result.matches.map((m) => m.number)).toEqual([vpn.number]);
      expect(result.checked).toBeGreaterThan(1);
      expect(result.usesChangedTo).toBe(false);
      expect(await db.select().from(ticketEvents)).toHaveLength(before.length);
    });
  });
});
