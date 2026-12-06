// Reports additions against a real Postgres: Volume per day or per week,
// the oldest open ticket, and "Toyota › Corolla" labels for dependent fields.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userActor, type Actor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { fieldDefinitions, ticketEvents, tickets, users } from "@/lib/db/schema";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const DAY = 86_400_000;

describe("reports additions", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let reports: typeof import("./reports");
  let agent: Actor;
  const now = Date.now();
  const ago = (days: number) => new Date(now - days * DAY);
  const range = (days: number) => ({ from: new Date(now - days * DAY).toISOString(), to: new Date(now + 60_000).toISOString() });

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    reports = await import("./reports");
    db = (await import("@/lib/db/client")).getDb();

    const [a, r] = await db
      .insert(users)
      .values([
        { email: "ava@acme-robotics.example", name: "Ava Agent", role: "agent" },
        { email: "jordan@northwind.example", name: "Jordan Lee", role: "requester" },
      ])
      .returning({ id: users.id });
    agent = userActor({ id: a.id, role: "agent" });

    // Make → Model → Color, written directly so this test doesn't depend on the fields service's dialog rules.
    await db.insert(fieldDefinitions).values([
      { entity: "ticket", key: "make", label: "Make", type: "dropdown", position: 1, options: [{ value: "toyota", label: "Toyota" }, { value: "ford", label: "Ford" }] },
      {
        entity: "ticket",
        key: "model",
        label: "Model",
        type: "dropdown",
        position: 2,
        dependsOn: "make",
        options: [
          { value: "corolla", label: "Corolla", parent: "toyota" },
          { value: "focus", label: "Focus", parent: "ford" },
        ],
      },
      {
        entity: "ticket",
        key: "color",
        label: "Color",
        type: "dropdown",
        position: 3,
        dependsOn: "model",
        options: [
          { value: "blue", label: "Blue", parent: "corolla" },
          { value: "blue_2", label: "Blue", parent: "focus" },
        ],
      },
    ]);

    // Five tickets over the last 20 days (one closed), each with a "created" event.
    const rows = await db
      .insert(tickets)
      .values([
        { subject: "Oldest", status: "open", requesterId: r.id, createdAt: ago(20), custom: { make: "toyota", model: "corolla", color: "blue" } },
        { subject: "Older but closed", status: "closed", requesterId: r.id, createdAt: ago(25), resolvedAt: ago(1) },
        { subject: "Ford", status: "pending", requesterId: r.id, createdAt: ago(9), custom: { make: "ford", model: "focus", color: "blue_2" } },
        { subject: "Ford again", status: "new", requesterId: r.id, createdAt: ago(3), custom: { make: "ford", model: "focus" } },
        { subject: "Today", status: "new", requesterId: r.id, createdAt: ago(0.01) },
      ])
      .returning({ id: tickets.id, number: tickets.number, createdAt: tickets.createdAt });
    await db.insert(ticketEvents).values(rows.map((t) => ({ ticketId: t.id, type: "created" as const, actorType: "system" as const, createdAt: t.createdAt })));
  });

  // Like a real install: every ticket sits in the default department and every
  // agent belongs to it, so agents see these tickets (reports are scoped by department).
  beforeAll(async () => {
    await db.execute(sql`update tickets set team_id = '00000000-0000-4000-8000-00000000c001' where team_id is null`);
    await db.execute(sql`insert into team_members (team_id, user_id)
      select '00000000-0000-4000-8000-00000000c001', id from users where role in ('agent', 'admin') on conflict do nothing`);
  });

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
  });

  it("counts Volume per day or per week, with the same totals", async () => {
    const f = range(30);
    const auto = await reports.volume(agent, f);
    const days = await reports.volume(agent, { ...f, interval: "day" });
    const weeks = await reports.volume(agent, { ...f, interval: "week" });
    // 30 days is short enough to count per day unless asked.
    expect(auto.interval).toBe("day");
    expect(days.interval).toBe("day");
    expect(weeks.interval).toBe("week");
    expect(days.points.length).toBeGreaterThanOrEqual(30);
    expect(weeks.points.length).toBeLessThanOrEqual(6);
    const total = (v: { points: { created: number }[] }) => v.points.reduce((s, p) => s + p.created, 0);
    // All five tickets were created inside the 30 days, the closed one included.
    expect(total(days)).toBe(5);
    expect(total(weeks)).toBe(total(days));

    // Past 400 days, "day" falls back to week and says so.
    const long = await reports.volume(agent, { ...range(500), interval: "day" });
    expect(long.interval).toBe("week");
    // Over 62 days counts per week unless asked.
    expect((await reports.volume(agent, range(90))).interval).toBe("week");
    expect((await reports.volume(agent, { ...range(90), interval: "day" })).interval).toBe("day");
    await expect(reports.volume(agent, { ...f, interval: "month" as never })).rejects.toMatchObject({ code: "ValidationFailed" });
  });

  it("finds the oldest open ticket under the filters", async () => {
    const oldest = await reports.oldestOpen(agent, range(30));
    expect(oldest?.ticketNumber).toBeDefined();
    // The open one from 20 days ago, not the older closed one.
    expect(oldest!.ageSeconds).toBeGreaterThan(20 * 86_400 - 60);
    expect(oldest!.ageSeconds).toBeLessThan(21 * 86_400);
    const ford = await reports.oldestOpen(agent, { ...range(30), custom: { make: "ford" } });
    expect(ford!.ageSeconds).toBeGreaterThan(9 * 86_400 - 60);
    expect(ford!.ageSeconds).toBeLessThan(10 * 86_400);
    expect(await reports.oldestOpen(agent, { ...range(30), custom: { make: "nope" } })).toBeNull();
    await expect(reports.oldestOpen(userActor({ id: agent.id!, role: "requester" }), range(30))).rejects.toMatchObject({ code: "Forbidden" });
  });

  it("labels a dependent field's groups with their chain", async () => {
    const byModel = await reports.breakdown(agent, { filters: range(30), groupBy: "custom.model" });
    expect(Object.fromEntries(byModel.rows.map((r) => [r.group, r.label]))).toMatchObject({ corolla: "Toyota › Corolla", focus: "Ford › Focus" });
    expect(byModel.rows.find((r) => r.group === "focus")?.created).toBe(2);

    const byColor = await reports.breakdown(agent, { filters: range(30), groupBy: "custom.color" });
    expect(Object.fromEntries(byColor.rows.map((r) => [r.group, r.label]))).toMatchObject({ blue: "Toyota › Corolla › Blue", blue_2: "Ford › Focus › Blue" });

    // The builder groups the same way.
    const built = await reports.runReport(agent, { metric: "tickets_created", ...range(30), groupBy: "custom.model" });
    expect(JSON.stringify(built)).toContain("Ford › Focus");
  });
});
