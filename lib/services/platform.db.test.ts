// Step 2 against a real Postgres: setup, sign-in rules, invites, roles and
// general settings. Email goes to a temporary capture outbox.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemActor, userActor } from "@/lib/auth/actor";
import { Conflict, Forbidden, ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const BASE = "http://localhost:3999";

describe("platform: setup, auth, users, settings", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let outbox: string;
  let adminId: string;

  // Imported after env vars are set, because these modules read them lazily.
  let setup: typeof import("./setup");
  let users: typeof import("./users");
  let settingsService: typeof import("./settings");
  let authModule: typeof import("@/lib/auth/auth");
  let db: ReturnType<typeof import("@/lib/db/client").getDb>;
  let schema: typeof import("@/lib/db/schema");
  let readOutbox: typeof import("@/lib/adapters/email/capture").readOutbox;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    outbox = await mkdtemp(path.join(tmpdir(), "unseat-outbox-"));
    Object.assign(process.env, {
      DATABASE_URL: temp.url,
      APP_SECRET: "test-app-secret-with-at-least-thirty-two-characters",
      APP_URL: BASE,
      EMAIL_DRIVER: "capture",
      EMAIL_OUTBOX_DIR: outbox,
    });
    delete process.env.SETUP_TOKEN;

    setup = await import("./setup");
    users = await import("./users");
    settingsService = await import("./settings");
    authModule = await import("@/lib/auth/auth");
    db = (await import("@/lib/db/client")).getDb();
    schema = await import("@/lib/db/schema");
    readOutbox = (await import("@/lib/adapters/email/capture")).readOutbox;
  });

  afterAll(async () => {
    await (db as unknown as { $client: { end: () => Promise<void> } })?.$client.end();
    delete (globalThis as { unseatDb?: unknown }).unseatDb;
    authModule?.resetAuthCache();
    await temp?.drop();
    if (outbox) await rm(outbox, { recursive: true, force: true });
  });

  const setupInput = {
    orgName: "Acme Robotics",
    supportAddress: "help@acme-robotics.example",
    timezone: "Europe/London",
    adminName: "Ada Admin",
    adminEmail: "Ada@Acme-Robotics.example",
    adminPassword: "correct-horse-battery",
    demoData: true,
  };

  /** Signs in over HTTP, like the browser does (so rate limits apply). */
  async function passwordSignIn(email: string, password: string): Promise<Response> {
    const auth = await authModule.getAuth();
    return auth.handler(
      new Request(`${BASE}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE },
        body: JSON.stringify({ email, password }),
      }),
    );
  }

  async function requestMagicLink(email: string): Promise<Response> {
    const auth = await authModule.getAuth();
    return auth.handler(
      new Request(`${BASE}/api/auth/sign-in/magic-link`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE },
        body: JSON.stringify({ email, callbackURL: "/tickets" }),
      }),
    );
  }

  describe("setup", () => {
    it("checks SETUP_TOKEN in constant time when it is set", () => {
      expect(setup.setupTokenMatches(undefined, undefined)).toBe(true);
      expect(setup.setupTokenMatches("abc", "abc")).toBe(true);
      expect(setup.setupTokenMatches("abd", "abc")).toBe(false);
      expect(setup.setupTokenMatches(undefined, "abc")).toBe(false);
    });

    it("refuses a wrong setup token", async () => {
      process.env.SETUP_TOKEN = "lock-it";
      await expect(setup.completeSetup({ ...setupInput, setupToken: "nope" })).rejects.toBeInstanceOf(ValidationFailed);
      delete process.env.SETUP_TOKEN;
    });

    it("validates input with field-level messages", async () => {
      const err = await setup
        .completeSetup({ ...setupInput, adminPassword: "short", timezone: "Mars/Olympus" })
        .catch((e) => e);
      expect(err).toBeInstanceOf(ValidationFailed);
      expect(Object.keys((err as ValidationFailed).issues).sort()).toEqual(["adminPassword", "timezone"]);
    });

    it("creates the admin, org settings, default mailbox and calendar, then runs demo seeds", async () => {
      const result = await setup.completeSetup(setupInput);
      adminId = result.adminId;
      expect(result.demo).not.toBeNull();
      // Whatever each area has built so far, setup itself never fails on a seed.
      for (const outcome of Object.values(result.demo!)) expect(["seeded", "skipped"]).toContain(outcome);

      const [admin] = await db.select().from(schema.users).where(eq(schema.users.id, adminId));
      expect(admin).toMatchObject({ email: "ada@acme-robotics.example", role: "admin", name: "Ada Admin" });

      const [box] = await db.select().from(schema.mailboxes).where(eq(schema.mailboxes.isDefault, true));
      expect(box.address).toBe("help@acme-robotics.example");
      expect(await db.select().from(schema.businessCalendars)).toHaveLength(1);

      const { getOrgName } = await import("@/lib/settings");
      expect(await getOrgName()).toBe("Acme Robotics");

      const events = await db.select().from(schema.adminEvents).where(eq(schema.adminEvents.type, "setup_completed"));
      expect(events).toHaveLength(1);
      expect(JSON.stringify(events[0])).not.toContain("correct-horse");
    });

    it("runs only once", async () => {
      await expect(setup.completeSetup({ ...setupInput, adminEmail: "eve@acme-robotics.example" })).rejects.toBeInstanceOf(Conflict);
    });
  });

  describe("sign-in", () => {
    it("lets the admin sign in with a password", async () => {
      const res = await passwordSignIn("ada@acme-robotics.example", "correct-horse-battery");
      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toContain("session_token");
    });

    it("rejects a wrong password", async () => {
      const res = await passwordSignIn("ada@acme-robotics.example", "wrong-password-123");
      expect(res.status).toBe(401);
    });

    it("never signs a requester in, even with a password row", async () => {
      const [requester] = await db
        .insert(schema.users)
        .values({ email: "customer@example.com", name: "Customer", role: "requester" })
        .returning();
      await users.savePasswordHash(db, requester.id, await authModule.hashPassword("customer-password-1"));
      const res = await passwordSignIn("customer@example.com", "customer-password-1");
      expect(res.ok).toBe(false);
      const rows = await db.select().from(schema.sessions).where(eq(schema.sessions.userId, requester.id));
      expect(rows).toHaveLength(0);
    });

    it("emails a magic link to staff only, and the link signs them in", async () => {
      const before = (await readOutbox(outbox)).length;
      expect((await requestMagicLink("customer@example.com")).status).toBe(200);
      expect((await requestMagicLink("nobody@example.com")).status).toBe(200);
      // Same 200 for everyone, but no email for requesters or strangers.
      expect(await readOutbox(outbox)).toHaveLength(before);

      expect((await requestMagicLink("ada@acme-robotics.example")).status).toBe(200);
      const sent = (await readOutbox(outbox)).at(-1)!;
      expect(sent.to[0].address).toBe("ada@acme-robotics.example");
      expect(sent.from.address).toBe("help@acme-robotics.example");
      const link = sent.text.match(/https?:\/\/\S+/)?.[0];
      expect(link).toContain("/api/auth/magic-link/verify");

      const auth = await authModule.getAuth();
      const verify = await auth.handler(new Request(link!, { headers: { origin: BASE } }));
      expect(verify.status).toBe(302);
      expect(verify.headers.get("location")).toContain("/tickets");
      expect(verify.headers.get("set-cookie")).toContain("session_token");

      // A link works once.
      const again = await auth.handler(new Request(link!, { headers: { origin: BASE } }));
      expect(again.headers.get("set-cookie") ?? "").not.toContain("session_token=ey");
      expect(again.headers.get("location")).toContain("error");
    });
  });

  describe("users", () => {
    const admin = () => userActor({ id: adminId, role: "admin" });
    let agentId: string;

    it("invites an agent with an email and audits it", async () => {
      const before = (await readOutbox(outbox)).length;
      const result = await users.invite(admin(), { email: "Ben@Acme-Robotics.example", name: "Ben Agent", role: "agent" });
      agentId = result.user.id;
      expect(result.user).toMatchObject({ email: "ben@acme-robotics.example", role: "agent" });
      expect(result.inviteEmail).toBe("sent");
      const mail = (await readOutbox(outbox)).slice(before);
      expect(mail).toHaveLength(1);
      expect(mail[0].subject).toContain("invited");
      expect(mail[0].text).toContain("Ada Admin");
    });

    it("refuses a duplicate invite and promotes an existing requester", async () => {
      await expect(users.invite(admin(), { email: "ben@acme-robotics.example", name: "Ben", role: "agent" })).rejects.toBeInstanceOf(Conflict);
      const promoted = await users.invite(admin(), {
        email: "customer@example.com",
        name: "Cara Customer",
        role: "agent",
        temporaryPassword: "temporary-pass-1",
      });
      expect(promoted.user.role).toBe("agent");
      expect((await passwordSignIn("customer@example.com", "temporary-pass-1")).status).toBe(200);
    });

    it("keeps invites and role changes admin-only", async () => {
      const agent = userActor({ id: agentId, role: "agent" });
      await expect(users.invite(agent, { email: "x@example.com", name: "X", role: "admin" })).rejects.toBeInstanceOf(Forbidden);
      await expect(users.changeRole(agent, { userId: adminId, role: "agent" })).rejects.toBeInstanceOf(Forbidden);
      await expect(users.list(agent, {})).rejects.toBeInstanceOf(Forbidden);
    });

    it("lists staff with cursor pagination", async () => {
      const first = await users.list(admin(), { limit: 2 });
      expect(first.items).toHaveLength(2);
      expect(first.nextCursor).not.toBeNull();
      const second = await users.list(admin(), { limit: 2, cursor: first.nextCursor! });
      expect(second.items.map((u) => u.id)).not.toContain(first.items[0].id);
      expect([...first.items, ...second.items].every((u) => u.role !== "requester")).toBe(true);
    });

    it("lists assignable people for anyone who may update tickets, including the AI", async () => {
      const { aiActor } = await import("@/lib/auth/actor");
      const people = await users.listAssignable(aiActor());
      expect(people.map((p) => p.email)).toEqual(
        expect.arrayContaining(["ada@acme-robotics.example", "ben@acme-robotics.example"]),
      );
    });

    it("never demotes the last admin", async () => {
      await expect(users.changeRole(admin(), { userId: adminId, role: "agent" })).rejects.toBeInstanceOf(Conflict);
    });

    it("removing access ends the person's sessions", async () => {
      expect((await passwordSignIn("customer@example.com", "temporary-pass-1")).status).toBe(200);
      const [cara] = await db.select().from(schema.users).where(eq(schema.users.email, "customer@example.com"));
      await users.changeRole(admin(), { userId: cara.id, role: "requester" });
      expect(await db.select().from(schema.sessions).where(eq(schema.sessions.userId, cara.id))).toHaveLength(0);
      expect((await passwordSignIn("customer@example.com", "temporary-pass-1")).ok).toBe(false);
      const events = await db.select().from(schema.adminEvents).where(eq(schema.adminEvents.type, "role_changed"));
      expect(events.at(-1)).toMatchObject({ oldValue: { role: "agent" }, newValue: { role: "requester" } });
    });

    it("sets, then changes, a password only with the current one", async () => {
      const ben = userActor({ id: agentId, role: "agent" });
      expect((await users.me(ben)).hasPassword).toBe(false);
      await users.setPassword(ben, { newPassword: "bens-first-password" });
      expect((await users.me(ben)).hasPassword).toBe(true);
      await expect(users.setPassword(ben, { newPassword: "another-password-1" })).rejects.toBeInstanceOf(ValidationFailed);
      await expect(
        users.setPassword(ben, { currentPassword: "wrong-one-entirely", newPassword: "another-password-1" }),
      ).rejects.toBeInstanceOf(ValidationFailed);
      await users.setPassword(ben, { currentPassword: "bens-first-password", newPassword: "another-password-1" });
      expect((await passwordSignIn("ben@acme-robotics.example", "another-password-1")).status).toBe(200);
    });
  });

  describe("general settings", () => {
    it("updates org, branding and the default mailbox with an audit row", async () => {
      const admin = userActor({ id: adminId, role: "admin" });
      const saved = await settingsService.updateGeneral(admin, {
        orgName: "Acme Robotics Ltd",
        supportAddress: "Support@Acme-Robotics.example",
        timezone: "America/New_York",
        helpdeskName: "Acme IT Help",
      });
      expect(saved).toEqual({
        orgName: "Acme Robotics Ltd",
        supportAddress: "support@acme-robotics.example",
        timezone: "America/New_York",
        helpdeskName: "Acme IT Help",
      });
      expect(await db.select().from(schema.mailboxes)).toHaveLength(1);
      const [event] = await db.select().from(schema.adminEvents).where(eq(schema.adminEvents.type, "settings_updated"));
      expect(event.oldValue).toMatchObject({ orgName: "Acme Robotics" });
      expect(event.newValue).toMatchObject({ orgName: "Acme Robotics Ltd" });
    });

    it("is admin-only", async () => {
      await expect(settingsService.getGeneral(systemActor())).resolves.toBeTruthy();
      await expect(settingsService.getGeneral(userActor({ id: adminId, role: "agent" }))).rejects.toBeInstanceOf(Forbidden);
    });
  });
});
