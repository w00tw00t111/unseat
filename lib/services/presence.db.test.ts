// Ticket presence against a real Postgres: who else has a ticket open, who
// is writing, and what arrived since the page loaded. Rows expire by the
// database clock, and nobody is ever shown (or shown) a ticket they can't see.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiActor, userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { messages, teamMembers, teams, ticketPresence, tickets, users } from "@/lib/db/schema";
import { Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const DEFAULT_TEAM = "00000000-0000-4000-8000-00000000c001";

describe("ticket presence", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let svc: typeof import("./presence");
  let ticketsSvc: typeof import("./tickets");
  let kim: Actor;
  let lee: Actor;
  let hal: Actor; // HR: can't see Service Desk tickets
  let ids: { kim: string; lee: string; hal: string };

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-presence-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.SUPPORT_EMAIL = "help@acme-robotics.example";
    svc = await import("./presence");
    ticketsSvc = await import("./tickets");
    db = (await import("@/lib/db/client")).getDb();

    const [k, l, h] = await db
      .insert(users)
      .values([
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
        { email: "lee@acme-robotics.example", name: "Lee Agent", role: "agent" },
        { email: "hal@acme-robotics.example", name: "Hal HR", role: "agent" },
      ])
      .returning();
    const [hr] = await db.insert(teams).values({ name: "HR", position: 5 }).returning();
    await db.insert(teamMembers).values([
      { teamId: DEFAULT_TEAM, userId: k.id },
      { teamId: DEFAULT_TEAM, userId: l.id },
      { teamId: hr.id, userId: h.id },
    ]);
    kim = userActor({ id: k.id, role: "agent" });
    lee = userActor({ id: l.id, role: "agent" });
    hal = userActor({ id: h.id, role: "agent" });
    ids = { kim: k.id, lee: l.id, hal: h.id };
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  async function newTicket(subject: string) {
    const { number } = await ticketsSvc.create(kim, { subject, bodyText: "It broke.", requesterEmail: "ann@acme-robotics.example", requesterName: "Ann Lee" });
    const [t] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, number));
    const [first] = await db.select({ id: messages.id }).from(messages).where(eq(messages.ticketId, t.id));
    return { number, id: t.id, seen: first.id };
  }

  const row = (ticketId: string, userId: string) =>
    db
      .select()
      .from(ticketPresence)
      .where(and(eq(ticketPresence.ticketId, ticketId), eq(ticketPresence.userId, userId)))
      .then((r) => r[0]);

  it("shows everyone else who has the ticket open, never the caller", async () => {
    const t = await newTicket("Printer jam");
    const first = await svc.beat(kim, { number: t.number, state: "viewing", seenMessageId: t.seen });
    expect(first.others).toEqual([]);
    expect(Date.parse(first.now)).not.toBeNaN();

    const seenByLee = await svc.beat(lee, { number: t.number, state: "replying", seenMessageId: t.seen });
    expect(seenByLee.others).toEqual([expect.objectContaining({ userId: ids.kim, name: "Kim Agent", state: "viewing" })]);
    const seenByKim = await svc.beat(kim, { number: t.number, state: "viewing", seenMessageId: t.seen });
    expect(seenByKim.others).toEqual([expect.objectContaining({ userId: ids.lee, name: "Lee Agent", state: "replying" })]);
  });

  it("drops a person 30 seconds after their last beat, and on leave at once", async () => {
    const t = await newTicket("Monitor flicker");
    await svc.beat(lee, { number: t.number, state: "viewing", seenMessageId: t.seen });
    await db.update(ticketPresence).set({ lastSeenAt: sql`now() - interval '31 seconds'` }).where(eq(ticketPresence.userId, ids.lee));
    expect((await svc.beat(kim, { number: t.number, state: "viewing", seenMessageId: t.seen })).others).toEqual([]);

    await svc.beat(lee, { number: t.number, state: "viewing", seenMessageId: t.seen });
    expect((await svc.beat(kim, { number: t.number, state: "viewing", seenMessageId: t.seen })).others).toHaveLength(1);
    await svc.leave(lee, { number: t.number });
    expect(await row(t.id, ids.lee)).toBeUndefined();
    expect((await svc.beat(kim, { number: t.number, state: "viewing", seenMessageId: t.seen })).others).toEqual([]);
  });

  it("restarts state_since only when what they're doing changes", async () => {
    const t = await newTicket("Keyboard keys");
    await svc.beat(kim, { number: t.number, state: "viewing", seenMessageId: t.seen });
    await db.update(ticketPresence).set({ stateSince: sql`now() - interval '5 minutes'` }).where(eq(ticketPresence.ticketId, t.id));
    const before = (await row(t.id, ids.kim)).stateSince.getTime();

    await svc.beat(kim, { number: t.number, state: "viewing", seenMessageId: t.seen });
    expect((await row(t.id, ids.kim)).stateSince.getTime()).toBe(before);

    await svc.beat(kim, { number: t.number, state: "replying", seenMessageId: t.seen });
    const changed = await row(t.id, ids.kim);
    expect(changed.state).toBe("replying");
    expect(changed.stateSince.getTime()).toBeGreaterThan(before);
  });

  it("gives NotFound for a ticket the caller can't see, and never lists someone who lost access", async () => {
    const t = await newTicket("Badge reader");
    await expect(svc.beat(hal, { number: t.number, state: "viewing", seenMessageId: t.seen })).rejects.toThrow(NotFound);
    await expect(svc.leave(hal, { number: t.number })).rejects.toThrow(NotFound);
    expect(await row(t.id, ids.hal)).toBeUndefined();

    // Hal's row from when he could still see it (say the ticket moved team since).
    await db.insert(ticketPresence).values({ ticketId: t.id, userId: ids.hal, state: "replying" });
    expect((await svc.beat(kim, { number: t.number, state: "viewing", seenMessageId: t.seen })).others).toEqual([]);
  });

  it("is for people only, and checks its input", async () => {
    const t = await newTicket("VPN drops");
    await expect(svc.beat(aiActor(), { number: t.number, state: "viewing", seenMessageId: t.seen })).rejects.toThrow(Forbidden);
    const key: Actor = { type: "api_key", id: ids.kim, role: null, scopes: ["tickets:read", "tickets:write"] };
    await expect(svc.beat(key, { number: t.number, state: "viewing", seenMessageId: t.seen })).rejects.toThrow(Forbidden);
    await expect(svc.beat(kim, { number: t.number, state: "typing" as never, seenMessageId: t.seen })).rejects.toThrow(ValidationFailed);
    await expect(svc.beat(kim, { number: 999_999, state: "viewing", seenMessageId: null })).rejects.toThrow(NotFound);
  });

  it("reports what arrived after the page loaded, from anyone but the caller", async () => {
    const t = await newTicket("Laptop battery");
    expect((await svc.beat(kim, { number: t.number, state: "viewing", seenMessageId: t.seen })).newer).toBeNull();

    // Kim's own note never counts.
    await ticketsSvc.addNote(kim, { number: t.number, bodyText: "Checking the warranty." });
    expect((await svc.beat(kim, { number: t.number, state: "viewing", seenMessageId: t.seen })).newer).toBeNull();

    await ticketsSvc.reply(lee, { number: t.number, bodyText: "A new battery is on its way." });
    const newer = (await svc.beat(kim, { number: t.number, state: "replying", seenMessageId: t.seen })).newer;
    expect(newer).toMatchObject({ authorName: "Lee Agent", kind: "reply", count: 1 });

    // Lee's own reply isn't news to Lee; Kim's note is.
    expect((await svc.beat(lee, { number: t.number, state: "viewing", seenMessageId: t.seen })).newer).toMatchObject({
      authorName: "Kim Agent",
      kind: "note",
      count: 1,
    });
    // Once the page shows the newest message, nothing is new.
    expect((await svc.beat(kim, { number: t.number, state: "viewing", seenMessageId: newer!.messageId })).newer).toBeNull();
  });

  it("prunes rows nobody refreshed for a day", async () => {
    const t = await newTicket("Old tab");
    await svc.beat(lee, { number: t.number, state: "viewing", seenMessageId: t.seen });
    await db.update(ticketPresence).set({ lastSeenAt: sql`now() - interval '2 days'` }).where(eq(ticketPresence.ticketId, t.id));
    expect((await svc.pruneStalePresence()).removed).toBeGreaterThanOrEqual(1);
    expect(await row(t.id, ids.lee)).toBeUndefined();
  });
});
