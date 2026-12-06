// The generated reporting views against a real Postgres: every custom field
// gets a typed column in reporting.ticket_custom in the same transaction that
// creates it, bad stored values read as null, columns never disappear, the
// "Personal data" flag moves values between the default and PII views without
// changing columns, and the self-heal rebuilds what was dropped or edited.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { aiModelPrices, aiRuns, fieldDefinitions, settings, tickets, users } from "@/lib/db/schema";
import { DEFAULT_PRICES } from "@/lib/ai/registry";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

describe("reporting views", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let fields: typeof import("./fields");
  let views: typeof import("./reporting-views");
  let admin: Actor;
  let agentId: string;
  let requesterId: string;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    fields = await import("./fields");
    views = await import("./reporting-views");
    db = (await import("@/lib/db/client")).getDb();

    const [a, k, r] = await db
      .insert(users)
      .values([
        { email: "dana@acme-robotics.example", name: "Dana Admin", role: "admin" },
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
        { email: "ann@acme-robotics.example", name: "Ann Lee", role: "requester" },
      ])
      .returning();
    admin = userActor({ id: a.id, role: "admin" });
    agentId = k.id;
    requesterId = r.id;
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
  });

  async function query<T>(text: ReturnType<typeof sql>): Promise<T[]> {
    return (await db.execute(text)) as unknown as T[];
  }

  /** Column name -> Postgres type, in view order. */
  async function columns(schema: string): Promise<[string, string][]> {
    const rows = await query<{ column_name: string; data_type: string }>(
      sql`select column_name, data_type from information_schema.columns
          where table_schema = ${schema} and table_name = 'ticket_custom' order by ordinal_position`,
    );
    return rows.map((r) => [r.column_name, r.data_type]);
  }

  async function customRow(schema: "reporting" | "reporting_pii", ticketId: string): Promise<Record<string, unknown>> {
    const [row] = await query<Record<string, unknown>>(sql`select * from ${sql.raw(schema)}.ticket_custom where ticket_id = ${ticketId}`);
    return row;
  }

  async function comment(view: string): Promise<string | null> {
    const [row] = await query<{ c: string | null }>(sql`select obj_description(to_regclass(${view}), 'pg_class') as c`);
    return row.c;
  }

  let goodTicket: string;
  let badTicket: string;

  it("adds the right typed column for every field type", async () => {
    const opts = [{ label: "Laptop" }, { label: "Phone" }];
    await fields.save(admin, { label: "Asset tag", type: "text" });
    const notes = await fields.save(admin, { label: "Notes", type: "paragraph" });
    await fields.save(admin, { label: "Seats", type: "number" });
    await fields.save(admin, { label: "Cost", type: "decimal" });
    await fields.save(admin, { label: "VIP", type: "checkbox" });
    await fields.save(admin, { label: "Due", type: "date" });
    await fields.save(admin, { label: "Device", type: "dropdown", options: opts });
    await fields.save(admin, { label: "Apps", type: "multiselect", options: [{ label: "Outlook" }, { label: "Teams" }] });
    await fields.save(admin, { label: "Link", type: "url" });
    await fields.save(admin, { label: "Owner", type: "agent" });

    // Paragraphs start as personal data; everything else doesn't.
    expect(notes.sensitive).toBe(true);
    expect((await fields.list(admin, {})).filter((f) => f.sensitive).map((f) => f.key)).toEqual(["notes"]);

    const expected: [string, string][] = [
      ["ticket_id", "uuid"],
      ["ticket_number", "integer"],
      ["cf_asset_tag", "text"],
      ["cf_notes", "text"],
      ["cf_seats", "bigint"],
      ["cf_cost", "numeric"],
      ["cf_vip", "boolean"],
      ["cf_due", "date"],
      ["cf_device", "text"],
      ["cf_device_label", "text"],
      ["cf_apps", "text"],
      ["cf_link", "text"],
      ["cf_owner", "uuid"],
      ["cf_owner_name", "text"],
    ];
    expect(await columns("reporting")).toEqual(expected);
    expect(await columns("reporting_pii")).toEqual(expected);
    expect(await comment("reporting.ticket_custom")).toMatch(/^unseat:fields:[0-9a-f]{64}$/);
    expect(await comment("reporting_pii.ticket_custom")).toBe(await comment("reporting.ticket_custom"));
  });

  it("reads good values with their types and labels, and bad stored values as null", async () => {
    const [good, bad] = await db
      .insert(tickets)
      .values([
        {
          subject: "Laptop won't boot",
          requesterId,
          custom: {
            asset_tag: "ACME-0042",
            notes: "Ann's home address is on the sticky note",
            seats: 3,
            cost: 12.5,
            vip: true,
            due: "2026-12-24",
            device: "laptop",
            apps: ["teams", "outlook"],
            link: "https://acme-robotics.example/kb/1",
            owner: agentId,
          },
        },
        {
          subject: "Corrupt values",
          requesterId,
          // What old data or a manual edit could leave behind.
          custom: {
            asset_tag: 42,
            seats: 2.5,
            cost: "lots",
            vip: "yes",
            due: "2026-02-30",
            device: ["laptop"],
            apps: "outlook",
            owner: "kim",
          },
        },
      ])
      .returning();
    goodTicket = good.id;
    badTicket = bad.id;

    const row = await customRow("reporting_pii", good.id);
    expect(row).toMatchObject({
      ticket_number: good.number,
      cf_asset_tag: "ACME-0042",
      cf_notes: "Ann's home address is on the sticky note",
      cf_seats: "3", // bigint comes back as a string from the driver
      cf_cost: "12.5",
      cf_vip: true,
      cf_device: "laptop",
      cf_device_label: "Laptop",
      cf_apps: "Teams; Outlook",
      cf_link: "https://acme-robotics.example/kb/1",
      cf_owner: agentId,
      cf_owner_name: "Kim Agent",
    });
    const [due] = await query<{ d: string }>(sql`select cf_due::text as d from reporting_pii.ticket_custom where ticket_id = ${good.id}`);
    expect(due.d).toBe("2026-12-24");

    const broken = await customRow("reporting_pii", bad.id);
    for (const [key, value] of Object.entries(broken)) {
      if (key === "ticket_id" || key === "ticket_number") continue;
      expect(value, key).toBeNull();
    }
  });

  it("hides a sensitive field's value from the default view only", async () => {
    expect((await customRow("reporting", goodTicket)).cf_notes).toBeNull();
    expect((await customRow("reporting_pii", goodTicket)).cf_notes).toBe("Ann's home address is on the sticky note");
  });

  it("flips the Personal data flag without changing columns, and moves custom_fields_flat rows", async () => {
    const device = (await fields.list(admin, {})).find((f) => f.key === "device")!;
    const before = { plain: await columns("reporting"), pii: await columns("reporting_pii") };
    const flatKeys = async (schema: string) =>
      (
        await query<{ field_key: string }>(
          sql`select distinct field_key from ${sql.raw(schema)}.custom_fields_flat where ticket_id = ${goodTicket} order by field_key`,
        )
      ).map((r) => r.field_key);
    expect(await flatKeys("reporting")).toContain("device");
    expect(await flatKeys("reporting_pii")).toEqual(["notes"]);

    const flipped = await fields.save(admin, { ...device, description: device.description ?? undefined, sensitive: true });
    expect(flipped.sensitive).toBe(true);
    expect(await columns("reporting")).toEqual(before.plain);
    expect(await columns("reporting_pii")).toEqual(before.pii);
    expect(await customRow("reporting", goodTicket)).toMatchObject({ cf_device: null, cf_device_label: null });
    expect(await customRow("reporting_pii", goodTicket)).toMatchObject({ cf_device: "laptop", cf_device_label: "Laptop" });
    expect(await flatKeys("reporting")).not.toContain("device");
    expect(await flatKeys("reporting_pii")).toEqual(["device", "notes"]);

    // Leaving the flag out keeps it as it is.
    const renamed = await fields.save(admin, { id: device.id, label: "Device type", type: "dropdown", options: device.options });
    expect(renamed.sensitive).toBe(true);

    await fields.save(admin, { ...device, description: device.description ?? undefined, sensitive: false });
    expect(await columns("reporting")).toEqual(before.plain);
    expect(await customRow("reporting", goodTicket)).toMatchObject({ cf_device: "laptop", cf_device_label: "Laptop" });
    expect(await flatKeys("reporting")).toContain("device");
    expect(await flatKeys("reporting_pii")).toEqual(["notes"]);
  });

  it("keeps an archived field's column and values", async () => {
    const seats = (await fields.list(admin, {})).find((f) => f.key === "seats")!;
    const before = await columns("reporting");
    await fields.archive(admin, { id: seats.id });
    await views.ensureReportingViews(db);
    expect(await columns("reporting")).toEqual(before);
    expect((await customRow("reporting", goodTicket)).cf_seats).toBe("3");
    await fields.restore(admin, { id: seats.id });
  });

  it("adds new fields at the end, whatever their display position", async () => {
    const before = await columns("reporting");
    const extra = await fields.save(admin, { label: "Building", type: "text" });
    await fields.reorder(admin, { ids: [extra.id, ...(await fields.list(admin, {})).filter((f) => f.id !== extra.id).map((f) => f.id)] });
    await views.ensureReportingViews(db);
    expect(await columns("reporting")).toEqual([...before, ["cf_building", "text"]]);
  });

  it("is cheap and quiet when nothing changed", async () => {
    await views.ensureReportingViews(db);
    const again = await views.ensureReportingViews(db);
    expect(again).toMatchObject({ rebuilt: false, reason: null, ownerOk: true, versionUpdated: false, prices: { upserted: 0, removed: 0 } });
  });

  it("rolls back a new field when its view can't be built", async () => {
    // A hand-edited view with a column the builder doesn't make can't be replaced.
    const cols = (await columns("reporting")).map(([name]) => name);
    await db.execute(sql.raw(`create or replace view reporting.ticket_custom as select ${cols.join(", ")}, 1 as cf_by_hand from reporting_pii.ticket_custom`));
    const err = await fields.save(admin, { label: "Floor", type: "text" }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(await db.select().from(fieldDefinitions).where(eq(fieldDefinitions.key, "floor"))).toEqual([]);

    // The self-heal recreates it from the field list.
    const healed = await views.ensureReportingViews(db);
    expect(healed).toMatchObject({ rebuilt: true, reason: "outdated" });
    expect((await columns("reporting")).map(([name]) => name)).toEqual(cols);
  });

  it("rebuilds a dropped view and gives the reporting role its access back", async () => {
    const role = `unseat_reporting_${randomBytes(3).toString("hex")}`;
    const password = randomBytes(12).toString("hex");
    const owner = postgres(temp.url, { max: 1, onnotice: () => {} });
    const dbName = new URL(temp.url).pathname.slice(1);
    await owner.unsafe(`create role ${role} login password '${password}'`);
    await owner.unsafe(`grant connect on database ${dbName} to ${role}`);
    await owner.unsafe(`grant usage on schema reporting to ${role}`);
    const url = new URL(temp.url);
    url.username = role;
    url.password = password;
    const reader = postgres(url.toString(), { max: 1, onnotice: () => {} });
    try {
      await db.execute(sql`drop view reporting.ticket_custom`);
      const healed = await views.ensureReportingViews(db, { role });
      expect(healed).toMatchObject({ rebuilt: true, reason: "missing" });
      expect(await comment("reporting.ticket_custom")).toBe(await comment("reporting_pii.ticket_custom"));

      const [row] = await reader`select cf_notes, cf_asset_tag from reporting.ticket_custom where ticket_id = ${goodTicket}`;
      expect(row).toEqual({ cf_notes: null, cf_asset_tag: "ACME-0042" });
      // Personal data isn't shared with this role, so no grant on the PII view.
      await expect(reader`select cf_notes from reporting_pii.ticket_custom`).rejects.toThrow(/permission denied/);
    } finally {
      await reader.end();
      await owner.unsafe(`revoke all on all tables in schema reporting from ${role}`);
      await owner.unsafe(`revoke all on all tables in schema reporting_pii from ${role}`);
      await owner.unsafe(`revoke usage on schema reporting from ${role}`);
      await owner.unsafe(`revoke connect on database ${dbName} from ${role}`);
      await owner.unsafe(`drop role ${role}`);
      await owner.end();
    }
  });

  it("grants this database's own reporting role by default, PII view only once shared", async () => {
    const { reportingRoleName } = await import("@/lib/reporting/role");
    const dbName = new URL(temp.url).pathname.slice(1);
    const role = reportingRoleName(dbName);
    const owner = postgres(temp.url, { max: 1, onnotice: () => {} });
    const canRead = async (view: string) => {
      const [row] = await owner`select has_table_privilege(${role}, ${view}, 'SELECT') as ok`;
      return row.ok as boolean;
    };
    await owner.unsafe(`create role ${role} nologin`);
    try {
      await db.execute(sql`drop view reporting.ticket_custom`);
      await views.ensureReportingViews(db);
      expect(await canRead("reporting.ticket_custom")).toBe(true);
      expect(await canRead("reporting_pii.ticket_custom")).toBe(false);

      await owner.unsafe(`grant usage on schema reporting_pii to ${role}`);
      await db.execute(sql`drop view reporting.ticket_custom`);
      await db.execute(sql`drop view reporting_pii.ticket_custom`);
      await views.ensureReportingViews(db);
      expect(await canRead("reporting_pii.ticket_custom")).toBe(true);
    } finally {
      await owner.unsafe(`revoke all on all tables in schema reporting from ${role}`);
      await owner.unsafe(`revoke all on all tables in schema reporting_pii from ${role}`);
      await owner.unsafe(`revoke usage on schema reporting_pii from ${role}`);
      await owner.unsafe(`drop role ${role}`);
      await owner.end();
    }
  });

  it("records the app version in reporting.install, keeping the install id", async () => {
    const [before] = await db.select().from(settings).where(eq(settings.key, "install"));
    const id = (before.value as { id: string }).id;
    const [row] = await query<{ install_id: string; unseat_version: string }>(sql`select install_id, unseat_version from reporting.install`);
    expect(row).toEqual({ install_id: id, unseat_version: views.APP_VERSION });
  });

  it("syncs model prices so reporting.ai_runs.cost_usd works", async () => {
    const ai = await import("./ai");
    // Defaults are there after the sweep's sync.
    const priced = await db.select().from(aiModelPrices);
    expect(priced.map((p) => p.model).sort()).toEqual(Object.keys(DEFAULT_PRICES).sort());

    const save = (prices: Record<string, { input: number; output: number }>) =>
      ai.saveAiSettings(admin, { provider: null, model: null, autoSend: false, autoSendThreshold: 0.8, prices });
    await save({ "gpt-test-model": { input: 1, output: 2 }, "claude-haiku-5-5": { input: 0.3, output: 0.9 } });
    const after = new Map((await db.select().from(aiModelPrices)).map((p) => [p.model, p]));
    expect(after.get("gpt-test-model")).toMatchObject({ inputPerMillion: 1, outputPerMillion: 2 });
    expect(after.get("claude-haiku-5-5")).toMatchObject({ inputPerMillion: 0.3, outputPerMillion: 0.9 });

    await db.insert(aiRuns).values([
      { ticketId: goodTicket, step: "triage", provider: "openai", model: "gpt-test-model", inputTokens: 1_000_000, outputTokens: 500_000, status: "ok" },
      { ticketId: goodTicket, step: "triage", provider: "openai", model: "gpt-unpriced", inputTokens: 100, outputTokens: 10, status: "ok" },
    ]);
    const costs = await query<{ model: string; cost_usd: string | null }>(
      sql`select model, cost_usd from reporting.ai_runs where ticket_id = ${goodTicket} order by model`,
    );
    expect(costs).toEqual([
      { model: "gpt-test-model", cost_usd: "2.000000" },
      { model: "gpt-unpriced", cost_usd: null },
    ]);

    // Removing overrides: the default comes back, a model with no default goes.
    await save({});
    const reset = new Map((await db.select().from(aiModelPrices)).map((p) => [p.model, p]));
    expect(reset.has("gpt-test-model")).toBe(false);
    expect(reset.get("claude-haiku-5-5")).toMatchObject({
      inputPerMillion: DEFAULT_PRICES["claude-haiku-5-5"].input,
      outputPerMillion: DEFAULT_PRICES["claude-haiku-5-5"].output,
    });
  });

  it("gives every ticket a row, even one with bad values", async () => {
    const [count] = await query<{ n: number }>(sql`select count(*)::int as n from reporting.ticket_custom where ticket_id in (${goodTicket}, ${badTicket})`);
    expect(count.n).toBe(2);
  });
});
