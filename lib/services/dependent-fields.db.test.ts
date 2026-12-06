// Dependent dropdowns (Make → Model → Color) against a real Postgres: the
// fields service keeps the chain's shape valid, and tickets.update keeps
// every ticket's values valid, clearing children when a parent changes.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { ticketEvents, tickets, users } from "@/lib/db/schema";
import { ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

async function issuesOf(promise: Promise<unknown>): Promise<Record<string, string>> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof ValidationFailed) return err.issues;
    throw err;
  }
  throw new Error("expected ValidationFailed");
}

describe("dependent dropdowns", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let fields: typeof import("./fields");
  let ticketsSvc: typeof import("./tickets");
  let admin: Actor;
  type Field = Awaited<ReturnType<typeof import("./fields").save>>;
  let make: Field;
  let model: Field;
  let color: Field;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-chain-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.SUPPORT_EMAIL = "help@acme-robotics.example";
    fields = await import("./fields");
    ticketsSvc = await import("./tickets");
    db = (await import("@/lib/db/client")).getDb();
    const [a] = await db.insert(users).values({ email: "dana@acme-robotics.example", name: "Dana Admin", role: "admin" }).returning();
    admin = userActor({ id: a.id, role: "admin" });

    make = await fields.save(admin, { label: "Make", type: "dropdown", options: [{ label: "Toyota" }, { label: "Honda" }, { label: "Tesla" }] });
    model = await fields.save(admin, {
      label: "Model",
      type: "dropdown",
      dependsOn: "make",
      requiredToResolve: true,
      options: [
        { label: "Corolla", parent: "toyota" },
        { label: "Camry", parent: "toyota" },
        { label: "Civic", parent: "honda" },
      ],
    });
    color = await fields.save(admin, {
      label: "Color",
      type: "dropdown",
      dependsOn: "model",
      options: [
        { label: "Blue", parent: "corolla" },
        { label: "Blue", parent: "civic" },
        { label: "Red", parent: "civic" },
      ],
    });
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  /** A field as the settings form sends it back (no nulls). */
  function edit(field: Field) {
    return { ...field, description: field.description ?? undefined };
  }

  async function newTicket() {
    return ticketsSvc.create(admin, { subject: "Pool car won't start", bodyText: "Dead battery?", requesterEmail: "ann@acme-robotics.example", requesterName: "Ann Lee" });
  }

  async function customOf(number: number) {
    const [row] = await db.select({ custom: tickets.custom }).from(tickets).where(eq(tickets.number, number));
    return row.custom;
  }

  async function fieldEvents(number: number) {
    const [t] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, number));
    return db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, t.id), eq(ticketEvents.type, "custom_field_changed")))
      .orderBy(ticketEvents.createdAt);
  }

  describe("fields service", () => {
    it("stores the parent field and each option's parent; the same name gets its own value under each parent", () => {
      expect(model.dependsOn).toBe("make");
      expect(color.options).toEqual([
        { value: "blue", label: "Blue", parent: "corolla" },
        { value: "blue_2", label: "Blue", parent: "civic" },
        { value: "red", label: "Red", parent: "civic" },
      ]);
    });

    it("never changes what a field depends on, or an option's parent", async () => {
      expect(await issuesOf(fields.save(admin, { ...edit(model), dependsOn: null }))).toHaveProperty("dependsOn");
      const moved = model.options.map((o) => (o.value === "civic" ? { ...o, parent: "toyota" } : o));
      expect((await issuesOf(fields.save(admin, { ...edit(model), options: moved }))).options).toMatch(/can't move to another parent/);
      // Leaving dependsOn out keeps it, and renaming a child option is fine.
      const renamed = await fields.save(admin, { ...edit(model), dependsOn: undefined, options: model.options.map((o) => (o.value === "camry" ? { ...o, label: "Camry Hybrid" } : o)) });
      expect(renamed.dependsOn).toBe("make");
      expect(renamed.options.find((o) => o.value === "camry")).toEqual({ value: "camry", label: "Camry Hybrid", parent: "toyota" });
      model = renamed;
    });

    it("needs every child option under a real parent option, and keeps parents off plain fields", async () => {
      expect((await issuesOf(fields.save(admin, { ...edit(model), options: [...model.options, { label: "Model S" }] }))).options).toMatch(/Choose which Make/);
      expect((await issuesOf(fields.save(admin, { ...edit(model), options: [...model.options, { label: "Focus", parent: "ford" }] }))).options).toMatch(/Choose which Make/);
      expect((await issuesOf(fields.save(admin, { ...edit(make), options: [...make.options, { label: "Kia", parent: "x" }] }))).options).toMatch(/Only a field that depends/);
      expect((await issuesOf(fields.save(admin, { ...edit(model), options: [...model.options, { label: "corolla", parent: "toyota" }] }))).options).toMatch(/same parent/);
    });

    it("limits chains to three levels and to single-choice dropdowns", async () => {
      expect((await issuesOf(fields.save(admin, { label: "Trim", type: "dropdown", dependsOn: "color", options: [{ label: "Sport", parent: "red" }] }))).dependsOn).toMatch(/at most 3 levels/);
      expect((await issuesOf(fields.save(admin, { label: "Extras", type: "multiselect", dependsOn: "make", options: [{ label: "Roof rack", parent: "toyota" }] }))).dependsOn).toMatch(/Only dropdown/);
      const apps = await fields.save(admin, { label: "Apps", type: "multiselect", options: [{ label: "Outlook" }] });
      expect((await issuesOf(fields.save(admin, { label: "App version", type: "dropdown", dependsOn: apps.key, options: [{ label: "2024", parent: "outlook" }] }))).dependsOn).toMatch(/Only dropdown/);
      expect((await issuesOf(fields.save(admin, { label: "Ghost", type: "dropdown", dependsOn: "nope", options: [{ label: "A", parent: "a" }] }))).dependsOn).toMatch(/active field/);
    });

    it("won't remove a parent option that still has children, but will remove a childless one", async () => {
      const noHonda = make.options.filter((o) => o.value !== "honda");
      expect((await issuesOf(fields.save(admin, { ...edit(make), options: noHonda }))).options).toMatch(/"Honda" still has Model options/);
      make = await fields.save(admin, { ...edit(make), options: [...make.options, { label: "Lada" }] });
      make = await fields.save(admin, { ...edit(make), options: make.options.filter((o) => o.value !== "lada") });
      expect(make.options.map((o) => o.value)).toEqual(["toyota", "honda", "tesla"]);
    });

    it("won't archive a parent with an active child, or restore a child of an archived parent", async () => {
      expect((await issuesOf(fields.archive(admin, { id: model.id }))).id).toMatch(/Color depends on this field/);
      const plate = await fields.save(admin, { label: "Plate region", type: "dropdown", options: [{ label: "North" }] });
      const depot = await fields.save(admin, { label: "Depot", type: "dropdown", dependsOn: plate.key, options: [{ label: "Leeds", parent: "north" }] });
      await fields.archive(admin, { id: depot.id });
      await fields.archive(admin, { id: plate.id });
      expect((await issuesOf(fields.restore(admin, { id: depot.id }))).id).toMatch(/Restore Plate region first/);
      await fields.restore(admin, { id: plate.id });
      await fields.restore(admin, { id: depot.id });
    });
  });

  describe("tickets.update", () => {
    it("clears Model and Color in the same update when Make changes, with an event for each", async () => {
      const t = await newTicket();
      await ticketsSvc.update(admin, { number: t.number, custom: { make: "honda", model: "civic", color: "red" } });
      expect(await customOf(t.number)).toMatchObject({ make: "honda", model: "civic", color: "red" });

      await ticketsSvc.update(admin, { number: t.number, custom: { make: "toyota" } });
      const custom = await customOf(t.number);
      expect(custom.make).toBe("toyota");
      expect(custom).not.toHaveProperty("model");
      expect(custom).not.toHaveProperty("color");

      const last = (await fieldEvents(t.number)).slice(-3);
      expect(last.map((e) => [e.field, e.oldValue, e.newValue])).toEqual([
        ["make", "honda", "toyota"],
        ["model", "civic", null],
        ["color", "red", null],
      ]);
      expect(last[1].meta).toEqual({ cleared: "parent_changed", parent: "make" });
      expect(last[2].meta).toEqual({ cleared: "parent_changed", parent: "model" });
    });

    it("clears the children when the parent is emptied, and accepts a new chain in one go", async () => {
      const t = await newTicket();
      await ticketsSvc.update(admin, { number: t.number, custom: { make: "honda", model: "civic", color: "blue_2" } });
      await ticketsSvc.update(admin, { number: t.number, custom: { make: null } });
      expect(await customOf(t.number)).toEqual({});
      await ticketsSvc.update(admin, { number: t.number, custom: { make: "toyota", model: "corolla", color: "blue" } });
      expect(await customOf(t.number)).toEqual({ make: "toyota", model: "corolla", color: "blue" });
    });

    it("refuses a child that doesn't fit, and writes nothing", async () => {
      const t = await newTicket();
      await ticketsSvc.update(admin, { number: t.number, custom: { make: "toyota", model: "corolla" } });
      const before = await fieldEvents(t.number);

      expect(await issuesOf(ticketsSvc.update(admin, { number: t.number, custom: { model: "civic" } }))).toEqual({
        "custom.model": "Civic isn't a Model of Toyota",
      });
      expect(await issuesOf(ticketsSvc.update(admin, { number: t.number, custom: { make: null, model: "corolla" } }))).toEqual({
        "custom.model": "Choose a Make first",
      });
      expect(await issuesOf(ticketsSvc.update(admin, { number: t.number, custom: { make: "honda", model: "civic", color: "blue" } }))).toEqual({
        "custom.color": "Blue isn't a Color of Civic",
      });
      expect(await customOf(t.number)).toEqual({ make: "toyota", model: "corolla" });
      expect(await fieldEvents(t.number)).toHaveLength(before.length);
    });

    it("only needs the child to resolve when the parent value has children", async () => {
      const t = await newTicket();
      await ticketsSvc.update(admin, { number: t.number, custom: { make: "toyota" } });
      expect((await issuesOf(ticketsSvc.update(admin, { number: t.number, status: "resolved" }))).status).toMatch(/Model/);
      await ticketsSvc.update(admin, { number: t.number, custom: { make: "tesla" } });
      const resolved = await ticketsSvc.update(admin, { number: t.number, status: "resolved" });
      expect(resolved.status).toBe("resolved");
    });
  });
});
