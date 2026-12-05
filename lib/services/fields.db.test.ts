// Custom field service against a real Postgres (Step 5): keys and types
// never change, options in use can't be removed, fields are archived (never
// deleted), only admins manage them, and every change is audited.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemActor, userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { adminEvents, fieldDefinitions, tickets, users } from "@/lib/db/schema";
import { Forbidden, ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

describe("fields service", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let svc: typeof import("./fields");
  let admin: Actor;
  let agent: Actor;
  let requesterId: string;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    svc = await import("./fields");
    db = (await import("@/lib/db/client")).getDb();

    const [a, b, r] = await db
      .insert(users)
      .values([
        { email: "dana@acme-robotics.example", name: "Dana Admin", role: "admin" },
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
        { email: "ann@acme-robotics.example", name: "Ann Lee", role: "requester" },
      ])
      .returning();
    admin = userActor({ id: a.id, role: "admin" });
    agent = userActor({ id: b.id, role: "agent" });
    requesterId = r.id;
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
  });

  async function auditFor(entityId: string) {
    return db.select().from(adminEvents).where(eq(adminEvents.entityId, entityId));
  }

  it("creates a field with a key made from the label, and audits it", async () => {
    const field = await svc.save(admin, {
      label: "Café location",
      type: "dropdown",
      options: [{ label: "Floor 1" }, { label: "Floor 2" }],
      description: "Which floor the requester sits on",
    });
    expect(field.key).toBe("cafe_location");
    expect(field.options).toEqual([
      { value: "floor_1", label: "Floor 1" },
      { value: "floor_2", label: "Floor 2" },
    ]);
    expect(field.position).toBe(0);
    const events = await auditFor(field.id);
    expect(events.map((e) => e.type)).toEqual(["field_created"]);
    expect(events[0].actorType).toBe("user");
  });

  it("never changes the key or the type, but renames labels and options", async () => {
    const field = await svc.save(admin, { label: "Asset tag", type: "text" });
    const renamed = await svc.save(admin, { id: field.id, label: "Asset number", type: "text" });
    expect(renamed.key).toBe("asset_tag");
    expect(renamed.label).toBe("Asset number");

    const err = await svc.save(admin, { id: field.id, label: "Asset number", type: "number" }).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationFailed);
    expect((err as ValidationFailed).issues.type).toMatch(/can't change/);

    const audit = await auditFor(field.id);
    const update = audit.find((e) => e.type === "field_updated")!;
    expect((update.oldValue as { label: string }).label).toBe("Asset tag");
    expect((update.newValue as { label: string }).label).toBe("Asset number");
  });

  it("validates options: at least one, unique names, none for other types", async () => {
    const empty = await svc.save(admin, { label: "Region", type: "dropdown", options: [] }).catch((e) => e);
    expect((empty as ValidationFailed).issues.options).toMatch(/at least one/);

    const dupes = await svc.save(admin, { label: "Region", type: "multiselect", options: [{ label: "EU" }, { label: "eu" }] }).catch((e) => e);
    expect((dupes as ValidationFailed).issues.options).toMatch(/same name/);

    const text = await svc.save(admin, { label: "Notes for IT", type: "paragraph", options: [{ label: "ignored" }] });
    expect(text.options).toEqual([]);
  });

  it("refuses a second active field with the same name, and gives new keys a suffix", async () => {
    const err = await svc.save(admin, { label: "asset NUMBER", type: "text" }).catch((e) => e);
    expect((err as ValidationFailed).issues.label).toMatch(/already has this name/);

    const first = await svc.save(admin, { label: "Laptop model", type: "text" });
    await svc.archive(admin, { id: first.id });
    // The archived field still owns "laptop_model", so its old values keep their meaning.
    const second = await svc.save(admin, { label: "Laptop model", type: "text" });
    expect(second.key).toBe("laptop_model_2");
  });

  it("keeps option values when relabelled and blocks removing an option tickets use", async () => {
    const field = await svc.save(admin, { label: "Affected app", type: "multiselect", options: [{ label: "Outlook" }, { label: "Teams" }] });
    await db.insert(tickets).values({ subject: "Teams freezes", requesterId, custom: { [field.key]: ["teams"] } });

    const relabelled = await svc.save(admin, {
      id: field.id,
      label: "Affected app",
      type: "multiselect",
      options: [
        { value: "outlook", label: "Outlook (desktop)" },
        { value: "teams", label: "Microsoft Teams" },
        { label: "VPN" },
      ],
    });
    expect(relabelled.options.map((o) => o.value)).toEqual(["outlook", "teams", "vpn"]);

    const err = await svc
      .save(admin, { id: field.id, label: "Affected app", type: "multiselect", options: [{ value: "outlook", label: "Outlook" }] })
      .catch((e) => e);
    expect((err as ValidationFailed).issues.options).toMatch(/1 ticket uses "Microsoft Teams"/);

    // An unused option can go.
    const trimmed = await svc.save(admin, {
      id: field.id,
      label: "Affected app",
      type: "multiselect",
      options: [
        { value: "outlook", label: "Outlook" },
        { value: "teams", label: "Teams" },
      ],
    });
    expect(trimmed.options).toHaveLength(2);
  });

  it("makes requester-editable fields visible to requesters", async () => {
    const field = await svc.save(admin, { label: "Callback number", type: "text", editableByRequester: true });
    expect(field.visibleToRequester).toBe(true);
  });

  it("archives and restores, hiding archived fields from the default list", async () => {
    const field = await svc.save(admin, { label: "Old system", type: "checkbox" });
    await svc.archive(admin, { id: field.id });
    await svc.archive(admin, { id: field.id }); // twice is fine, and audited once

    expect((await svc.list(agent, {})).some((f) => f.id === field.id)).toBe(false);
    const all = await svc.list(admin, { includeArchived: true });
    expect(all.find((f) => f.id === field.id)?.archived).toBe(true);

    const back = await svc.restore(admin, { id: field.id });
    expect(back.archived).toBe(false);
    const [row] = await db.select().from(fieldDefinitions).where(eq(fieldDefinitions.id, field.id));
    expect(row).toBeTruthy(); // never deleted
    expect((await auditFor(field.id)).map((e) => e.type)).toEqual(["field_created", "field_archived", "field_restored"]);
  });

  it("reorders fields and records the new order", async () => {
    const before = await svc.list(admin, { includeArchived: true });
    const reversed = [...before].reverse().map((f) => f.id);
    await svc.reorder(admin, { ids: reversed });
    const after = await svc.list(admin, { includeArchived: true });
    expect(after.map((f) => f.id)).toEqual(reversed);

    const [event] = await db.select().from(adminEvents).where(eq(adminEvents.type, "fields_reordered"));
    expect(event.newValue).toEqual(after.map((f) => f.key));

    const twice = await svc.reorder(admin, { ids: [reversed[0], reversed[0]] }).catch((e) => e);
    expect(twice).toBeInstanceOf(ValidationFailed);
  });

  it("lets agents read but not manage fields", async () => {
    expect((await svc.list(agent, {})).length).toBeGreaterThan(0);
    await expect(svc.save(agent, { label: "Sneaky", type: "text" })).rejects.toBeInstanceOf(Forbidden);
    const [any] = await svc.list(agent, {});
    await expect(svc.archive(agent, { id: any.id })).rejects.toBeInstanceOf(Forbidden);
    await expect(svc.reorder(agent, { ids: [any.id] })).rejects.toBeInstanceOf(Forbidden);
  });

  it("seeds the demo fields once", async () => {
    // "Affected app" exists from an earlier test, so only "Device type" is added.
    expect(await svc.seedDemoFields(systemActor())).toEqual({ created: 1 });
    expect(await svc.seedDemoFields(systemActor())).toEqual({ created: 0 });
    const device = (await svc.list(admin, {})).find((f) => f.key === "device_type")!;
    expect(device.type).toBe("dropdown");
    expect(device.aiFillable).toBe(true);
    expect(device.options.map((o) => o.value)).toEqual(["laptop", "desktop", "phone", "tablet", "printer"]);
  });
});
