// The reporting role against a real Postgres: what it can and can't read,
// personal data on and off, password rotation and removal.
//
// Roles belong to the whole Postgres server, not one database, and DB test
// files run in parallel, so this file uses a random role name.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userActor, type Actor } from "@/lib/auth/actor";
import { users } from "@/lib/db/schema";
import { reportingRoleName } from "@/lib/reporting/role";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const role = `unseat_reporting_${randomBytes(4).toString("hex")}`;
// The old shared role's name, randomised too, so a real "unseat_reporting"
// on this server never leaks into the results.
const legacy = `unseat_reporting_legacy_${randomBytes(4).toString("hex")}`;
const options = { roleName: role, legacyRoleName: legacy };
// A second role, set up by hand with the fallback SQL.
const handRole = `unseat_reporting_${randomBytes(4).toString("hex")}`;

describe("reporting access", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let owner: postgres.Sql;
  let access: typeof import("./reporting-access");
  let admin: Actor;
  let agent: Actor;
  let reportingViews: string[];
  let piiViews: string[];
  const passwords: string[] = [];

  /** Connects as the reporting role; the caller must end() it. */
  function connectAs(password: string, as = role): postgres.Sql {
    const url = new URL(temp.url);
    url.username = as;
    url.password = password;
    return postgres(url.toString(), { max: 1, onnotice: () => {}, connect_timeout: 10 });
  }

  async function canLogIn(password: string): Promise<boolean> {
    const reader = connectAs(password);
    try {
      await reader`select 1`;
      return true;
    } catch (err) {
      expect(String(err)).toMatch(/password authentication failed/);
      return false;
    } finally {
      await reader.end();
    }
  }

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    process.env.DATABASE_URL_UNPOOLED = "";
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    access = await import("./reporting-access");
    const db = (await import("@/lib/db/client")).getDb();
    const [a, g] = await db
      .insert(users)
      .values([
        { email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" },
        { email: "ava@acme-robotics.example", name: "Ava Agent", role: "agent" },
      ])
      .returning({ id: users.id });
    admin = userActor({ id: a.id, role: "admin" });
    agent = userActor({ id: g.id, role: "agent" });

    owner = postgres(temp.url, { max: 1, onnotice: () => {} });
    const views = await owner<{ schema: string; name: string }[]>`
      select table_schema as schema, table_name as name from information_schema.views
      where table_schema in ('reporting', 'reporting_pii') order by 1, 2`;
    reportingViews = views.filter((v) => v.schema === "reporting").map((v) => `reporting.${v.name}`);
    piiViews = views.filter((v) => v.schema === "reporting_pii").map((v) => `reporting_pii.${v.name}`);
  });

  afterAll(async () => {
    // A leftover role would block dropping it later from any other database.
    if (owner) {
      for (const name of [role, handRole]) {
        const left = await owner`select 1 from pg_roles where rolname = ${name}`;
        if (left.length) await access.remove(admin, { roleName: name, legacyRoleName: legacy });
      }
      for (const name of [legacy, `${legacy}_b`]) {
        const left = await owner`select 1 from pg_roles where rolname = ${name}`;
        if (left.length) {
          await owner.unsafe(`drop owned by "${name}"`);
          await owner.unsafe(`drop role "${name}"`);
        }
      }
      await owner.end();
    }
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
  });

  it("is for admins only", async () => {
    await expect(access.getStatus(agent, options)).rejects.toMatchObject({ name: "Forbidden" });
    await expect(access.create(agent, options)).rejects.toMatchObject({ name: "Forbidden" });
    await expect(access.fallbackSql(agent, options)).rejects.toMatchObject({ name: "Forbidden" });
  });

  it("reports no role yet, that the app can manage roles, and connection details without the app's credentials", async () => {
    const status = await access.getStatus(admin, options);
    expect(status).toMatchObject({ roleName: role, roleExists: false, piiShared: false, createdAt: null, canManageRoles: true });
    // Loading the page also checks the generated custom field views.
    expect(status.views).toEqual({ ownerOk: true, fixSql: null });
    const dbName = new URL(temp.url).pathname.slice(1);
    expect(status.connection).toMatchObject({ database: dbName, user: role, hostIsInternal: true });
    // Only the reporting role is shown, never the app's own login.
    const appLogin = new URL(temp.url);
    expect(Object.keys(status.connection!)).not.toContain("password");
    expect(status.connection!.user).not.toBe(appLogin.username);
    const text = await access.fallbackSql(admin, options);
    expect(text).toContain(`grant connect on database "${dbName}" to "${role}";`);
  });

  it("has reporting views to check", () => {
    expect(reportingViews).toContain("reporting.tickets");
    expect(piiViews).toEqual(expect.arrayContaining(["reporting_pii.tickets", "reporting_pii.messages", "reporting_pii.requesters"]));
  });

  it("creates the role: it logs in with the generated password, stored only as a SCRAM verifier", async () => {
    const created = await access.create(admin, options);
    passwords.push(created.password);
    expect(created.password).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await canLogIn(created.password)).toBe(true);

    const [stored] = await owner`
      select a.rolpassword, r.rolconnlimit, r.rolconfig
      from pg_authid a join pg_roles r on r.oid = a.oid where a.rolname = ${role}`;
    expect(stored.rolpassword).toMatch(/^SCRAM-SHA-256\$4096:/);
    expect(stored.rolconnlimit).toBe(10);
    expect(stored.rolconfig).toEqual(expect.arrayContaining(["default_transaction_read_only=on", "statement_timeout=120s", "jit=off"]));

    const status = await access.getStatus(admin, options);
    expect(status).toMatchObject({ roleExists: true, piiShared: false, expiresAt: null });
    expect(status.createdAt).not.toBeNull();
    await expect(access.create(admin, options)).rejects.toMatchObject({ name: "Conflict" });
  });

  it("reads every reporting view and nothing else", async () => {
    const reader = connectAs(passwords[0]);
    try {
      for (const view of reportingViews) await reader.unsafe(`select * from ${view} limit 1`);
      for (const table of ["public.users", "public.messages", "public.settings", ...piiViews]) {
        await expect(reader.unsafe(`select * from ${table} limit 1`), table).rejects.toThrow(/permission denied/);
      }
    } finally {
      await reader.end();
    }
  });

  it("can't write anything, even after asking for a read-write transaction", async () => {
    const reader = connectAs(passwords[0]);
    try {
      await expect(reader`insert into public.users (email, name, role) values ('x@y.example', 'x', 'admin')`).rejects.toThrow(
        /read-only transaction/,
      );
      // The role may turn off its own read-only default; grants still stop it.
      await reader`set default_transaction_read_only = off`;
      await expect(reader`insert into public.users (email, name, role) values ('x@y.example', 'x', 'admin')`).rejects.toThrow(
        /permission denied/,
      );
      await expect(reader`update reporting.tickets set subject = 'x'`).rejects.toThrow(/permission denied|cannot update view/);
      await expect(reader`delete from public.settings`).rejects.toThrow(/permission denied/);
      await expect(reader`create table reporting.mine (id int)`).rejects.toThrow(/permission denied/);
      await expect(reader`create table public.mine (id int)`).rejects.toThrow(/permission denied/);
    } finally {
      await reader.end();
    }
  });

  it("reads reporting_pii only while personal data is shared", async () => {
    const shared = await access.setPiiShared(admin, { shared: true }, options);
    expect(shared.piiShared).toBe(true);
    let reader = connectAs(passwords[0]);
    try {
      for (const view of piiViews) await reader.unsafe(`select * from ${view} limit 1`);
    } finally {
      await reader.end();
    }

    // A view the app creates later is readable too (default privileges).
    await owner`create view reporting_pii.later_view as select 1 as one`;
    reader = connectAs(passwords[0]);
    try {
      expect(await reader`select one from reporting_pii.later_view`).toEqual([{ one: 1 }]);
    } finally {
      await reader.end();
    }

    const unshared = await access.setPiiShared(admin, { shared: false }, options);
    expect(unshared.piiShared).toBe(false);
    reader = connectAs(passwords[0]);
    try {
      for (const view of [...piiViews, "reporting_pii.later_view"]) {
        await expect(reader.unsafe(`select * from ${view} limit 1`), view).rejects.toThrow(/permission denied/);
      }
    } finally {
      await reader.end();
      await owner`drop view reporting_pii.later_view`;
    }
  });

  it("rotating the password stops the old one at once, and can set an expiry", async () => {
    const rotated = await access.rotate(admin, { expiresIn90Days: true }, options);
    passwords.push(rotated.password);
    expect(await canLogIn(passwords[0])).toBe(false);
    expect(await canLogIn(rotated.password)).toBe(true);

    const status = await access.getStatus(admin, options);
    const days = (Date.parse(status.expiresAt!) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89.9);
    expect(days).toBeLessThan(90.1);

    const again = await access.rotate(admin, {}, options);
    passwords.push(again.password);
    expect((await access.getStatus(admin, options)).expiresAt).toBeNull();
  });

  it("removing access drops the role, even with personal data shared", async () => {
    await access.setPiiShared(admin, { shared: true }, options);
    await access.remove(admin, options);
    expect(await owner`select 1 from pg_roles where rolname = ${role}`).toHaveLength(0);
    const status = await access.getStatus(admin, options);
    expect(status).toMatchObject({ roleExists: false, piiShared: false, createdAt: null });

    await expect(access.remove(admin, options)).rejects.toMatchObject({ name: "NotFound" });
    await expect(access.rotate(admin, {}, options)).rejects.toMatchObject({ name: "NotFound" });
    await expect(access.setPiiShared(admin, { shared: true }, options)).rejects.toMatchObject({ name: "NotFound" });
  });

  it("audits every action without ever storing a password", async () => {
    const events = await owner<{ type: string; actor_id: string; row: string }[]>`
      select type, actor_id, row_to_json(e)::text as row from admin_events e
      where entity = 'reporting_access' and entity_id = ${role} order by created_at, id`;
    expect(events.map((e) => e.type)).toEqual([
      "reporting_access_created",
      "reporting_pii_shared",
      "reporting_pii_unshared",
      "reporting_access_rotated",
      "reporting_access_rotated",
      "reporting_pii_shared",
      "reporting_access_removed",
    ]);
    expect(events.every((e) => e.actor_id === admin.id)).toBe(true);
    expect(passwords).toHaveLength(3);
    const everything = (await owner<{ t: string }[]>`select string_agg(row_to_json(e)::text, ' ') as t from admin_events e`)[0].t;
    const settingsRows = (await owner<{ t: string }[]>`select string_agg(value::text, ' ') as t from settings`)[0].t;
    for (const password of passwords) {
      expect(everything).not.toContain(password);
      expect(settingsRows).not.toContain(password);
    }
  });

  it("the hand-run fallback SQL works, and the app can still show and remove that role", async () => {
    const password = randomBytes(16).toString("hex");
    const text = (await access.fallbackSql(admin, { roleName: handRole, legacyRoleName: legacy }))
      .replace("replace-with-a-long-random-password", password)
      // Opt in to personal data too, as an admin following the comment would.
      .replaceAll("-- grant", "grant")
      .replaceAll("-- alter default", "alter default");
    await owner.unsafe(text);

    const reader = connectAs(password, handRole);
    try {
      for (const view of [...reportingViews, ...piiViews]) await reader.unsafe(`select * from ${view} limit 1`);
      await expect(reader`select * from public.users`).rejects.toThrow(/permission denied/);
    } finally {
      await reader.end();
    }

    const status = await access.getStatus(admin, { roleName: handRole, legacyRoleName: legacy });
    expect(status).toMatchObject({ roleExists: true, piiShared: true, createdAt: null, rotatedAt: null });
    await access.remove(admin, { roleName: handRole, legacyRoleName: legacy });
    expect(await owner`select 1 from pg_roles where rolname = ${handRole}`).toHaveLength(0);
  });

  it("names the role after this database by default", async () => {
    const dbName = new URL(temp.url).pathname.slice(1);
    const status = await access.getStatus(admin, { legacyRoleName: legacy });
    expect(status.roleName).toBe(reportingRoleName(dbName));
    expect(status.roleName).toMatch(/^unseat_reporting_unseat_test_[0-9a-f]{8}$/);
    expect(status.connection?.user).toBe(status.roleName);
    expect(await access.fallbackSql(admin, { legacyRoleName: legacy })).toContain(`create role "${status.roleName}"`);
  });

  it("finds the old shared role, cuts it off from this database, and drops it only when nothing else uses it", async () => {
    expect((await access.getStatus(admin, options)).legacy).toBeNull();
    const legacyAccess = await import("./reporting-access-legacy");
    await expect(legacyAccess.removeLegacy(admin, options)).rejects.toMatchObject({ name: "NotFound" });

    // Set up by hand the old way, and also allowed into another database on the server.
    const password = randomBytes(12).toString("hex");
    const dbName = new URL(temp.url).pathname.slice(1);
    const other = await createTempDatabase();
    try {
      await owner.unsafe(`create role "${legacy}" login password '${password}'`);
      await owner.unsafe(`grant connect on database "${dbName}" to "${legacy}"`);
      await owner.unsafe(`grant usage on schema reporting to "${legacy}"`);
      await owner.unsafe(`grant select on all tables in schema reporting to "${legacy}"`);
      await owner.unsafe(`grant connect on database "${new URL(other.url).pathname.slice(1)}" to "${legacy}"`);

      const before = await access.getStatus(admin, options);
      expect(before.legacy).toEqual({ roleName: legacy, piiShared: false });

      expect(await legacyAccess.removeLegacy(admin, options)).toEqual({ dropped: false });
      expect((await access.getStatus(admin, options)).legacy).toBeNull();
      const reader = connectAs(password, legacy);
      try {
        await expect(reader`select * from reporting.tickets limit 1`).rejects.toThrow(/permission denied/);
      } finally {
        await reader.end();
      }
      expect(await owner`select 1 from pg_roles where rolname = ${legacy}`).toHaveLength(1);
    } finally {
      await other.drop();
    }

    // A legacy role used by nothing else is dropped outright.
    const lone = `${legacy}_b`;
    await owner.unsafe(`create role "${lone}" login password '${password}'`);
    await owner.unsafe(`grant usage on schema reporting to "${lone}"`);
    await owner.unsafe(`grant select on all tables in schema reporting to "${lone}"`);
    expect(await legacyAccess.removeLegacy(admin, { ...options, legacyRoleName: lone })).toEqual({ dropped: true });
    expect(await owner`select 1 from pg_roles where rolname = ${lone}`).toHaveLength(0);

    const events = await owner<{ entity_id: string; meta: { dropped: boolean } }[]>`
      select entity_id, meta from admin_events where type = 'reporting_access_legacy_removed' order by created_at, id`;
    expect(events).toEqual([
      { entity_id: legacy, meta: { dropped: false } },
      { entity_id: lone, meta: { dropped: true } },
    ]);
  });
});
