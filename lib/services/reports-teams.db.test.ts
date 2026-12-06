// Reports and departments against a real Postgres: an agent's reports count
// only the tickets they may see, admins see all, group by Department rolls
// sub-departments up into their parents, and a wallboard shows only the
// departments it was given.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userActor, type Actor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import {
  teamMembers,
  teams,
  ticketEvents,
  tickets,
  users,
} from "@/lib/db/schema";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const DAY = 86_400_000;

describe("reports scoped by department", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let reports: typeof import("./reports");
  let wallboards: typeof import("./wallboards");
  let admin: Actor;
  let itAgent: Actor; // in IT, so IT › Network too
  let hrAgent: Actor; // in HR only
  const ids = { it: "", network: "", hr: "" };
  const now = Date.now();
  const range = () => ({
    from: new Date(now - 7 * DAY).toISOString(),
    to: new Date(now + 60_000).toISOString(),
  });

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], {
      env: {
        ...process.env,
        DATABASE_URL: temp.url,
        DATABASE_URL_UNPOOLED: "",
        VERCEL: "",
      },
    });
    process.env.DATABASE_URL = temp.url;
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    reports = await import("./reports");
    wallboards = await import("./wallboards");
    db = (await import("@/lib/db/client")).getDb();

    const [a, i, h, r] = await db
      .insert(users)
      .values([
        {
          email: "ada@acme-robotics.example",
          name: "Ada Admin",
          role: "admin",
        },
        { email: "ivan@acme-robotics.example", name: "Ivan IT", role: "agent" },
        { email: "hana@acme-robotics.example", name: "Hana HR", role: "agent" },
        {
          email: "jordan@northwind.example",
          name: "Jordan Lee",
          role: "requester",
        },
      ])
      .returning({ id: users.id });
    admin = userActor({ id: a.id, role: "admin" });
    itAgent = userActor({ id: i.id, role: "agent" });
    hrAgent = userActor({ id: h.id, role: "agent" });

    const [it, hr] = await db
      .insert(teams)
      .values([
        { name: "IT", position: 1 },
        { name: "HR", position: 2 },
      ])
      .returning({ id: teams.id });
    const [network] = await db
      .insert(teams)
      .values({ name: "Network", parentId: it.id })
      .returning({ id: teams.id });
    Object.assign(ids, { it: it.id, network: network.id, hr: hr.id });
    await db.insert(teamMembers).values([
      { teamId: it.id, userId: i.id },
      { teamId: hr.id, userId: h.id },
    ]);

    const created = new Date(now - DAY);
    const rows = await db
      .insert(tickets)
      .values([
        {
          subject: "Switch down",
          status: "open",
          requesterId: r.id,
          teamId: network.id,
          category: "network",
          createdAt: created,
        },
        {
          subject: "Laptop",
          status: "open",
          requesterId: r.id,
          teamId: it.id,
          category: "hardware",
          createdAt: created,
        },
        {
          subject: "Payslip",
          status: "open",
          requesterId: r.id,
          teamId: hr.id,
          category: "payroll",
          createdAt: new Date(now - 3 * DAY),
        },
        // No department, but assigned to the IT agent: they still see it.
        {
          subject: "Odd one",
          status: "new",
          requesterId: r.id,
          teamId: null,
          assigneeId: i.id,
          category: "other",
          createdAt: created,
        },
      ])
      .returning({ id: tickets.id, createdAt: tickets.createdAt });
    // Reports count arrivals from "created" events (Rule 6), so each ticket gets one.
    await db
      .insert(ticketEvents)
      .values(
        rows.map((t) => ({
          ticketId: t.id,
          type: "created" as const,
          actorType: "system" as const,
          createdAt: t.createdAt,
        })),
      );
  });

  afterAll(async () => {
    await temp?.drop();
  });

  it("counts every ticket for an admin and only visible ones for an agent", async () => {
    expect((await reports.overview(admin, range())).created).toBe(4);
    // IT, IT › Network and the ticket assigned to them; not HR's.
    expect((await reports.overview(itAgent, range())).created).toBe(3);
    expect((await reports.overview(hrAgent, range())).created).toBe(1);

    const open = (rows: { count: number }[]) =>
      rows.reduce((sum, b) => sum + b.count, 0);
    expect(open(await reports.backlog(admin, range()))).toBe(4);
    expect(open(await reports.backlog(hrAgent, range()))).toBe(1);
    expect((await reports.oldestOpen(itAgent, range()))?.ticketNumber).not.toBe(
      (await reports.oldestOpen(admin, range()))?.ticketNumber,
    );
    expect(await reports.listReportCategories(hrAgent)).toEqual(["payroll"]);

    const created = (r: Awaited<ReturnType<typeof reports.volume>>) =>
      r.points.reduce((sum, p) => sum + p.created, 0);
    expect(created(await reports.volume(admin, range()))).toBe(4);
    expect(created(await reports.volume(itAgent, range()))).toBe(3);

    const workload = await reports.workload(hrAgent, range());
    expect(workload.reduce((sum, w) => sum + w.open, 0)).toBe(1);
  });

  it("scopes the report builder, which saved reports and dashboards run through", async () => {
    const def = {
      metric: "tickets_created" as const,
      range: { preset: "7d" as const },
    };
    expect((await reports.runReport(admin, def)).total.value).toBe(4);
    expect((await reports.runReport(itAgent, def)).total.value).toBe(3);
    const byCategory = await reports.runReport(hrAgent, {
      ...def,
      groupBy: "category",
    });
    expect(byCategory.groups.map((g) => g.key)).toEqual(["payroll"]);
    expect(
      (
        await reports.run(hrAgent, {
          metric: "tickets_created",
          from: range().from,
          to: range().to,
        })
      ).rows[0].value,
    ).toBe(1);
  });

  it("rolls sub-departments up into their parents without changing the total", async () => {
    // One ticket in IT › Network: 1 under IT, 1 under IT › Network, still 1 in all.
    const onlyNetwork = { ...range(), team: [ids.network] };
    expect((await reports.overview(admin, onlyNetwork)).created).toBe(1);
    const b = await reports.breakdown(admin, {
      filters: onlyNetwork,
      groupBy: "team",
    });
    expect(b.groupLabel).toBe("Department");
    expect(b.groupNote).toMatch(
      /counts under its department and each parent department/,
    );
    expect(Object.fromEntries(b.rows.map((r) => [r.label, r.created]))).toEqual(
      { IT: 1, "IT › Network": 1 },
    );

    const built = await reports.runReport(admin, {
      metric: "tickets_created",
      range: { preset: "7d" },
      groupBy: "team",
      filters: { team: [ids.network] },
    });
    expect(built.total.value).toBe(1);
    expect(
      Object.fromEntries(built.groups.map((g) => [g.label, g.value])),
    ).toEqual({ IT: 1, "IT › Network": 1 });

    // Everything: IT holds its own ticket and Network's; no department reads "(none)".
    const all = await reports.breakdown(admin, {
      filters: range(),
      groupBy: "team",
    });
    expect(
      Object.fromEntries(all.rows.map((r) => [r.label, r.created])),
    ).toEqual({ IT: 2, "IT › Network": 1, HR: 1, "(none)": 1 });

    // An agent's breakdown has no rows for departments they can't see.
    const hr = await reports.breakdown(hrAgent, {
      filters: range(),
      groupBy: "team",
    });
    expect(hr.rows.map((r) => r.label)).toEqual(["HR"]);
  });

  it("filters by department, sub-departments included, and by no department", async () => {
    expect(
      (await reports.overview(admin, { ...range(), team: [ids.it] })).created,
    ).toBe(2);
    expect(
      (await reports.overview(admin, { ...range(), team: ["none"] })).created,
    ).toBe(1);
    // A filter never widens what an agent sees.
    expect(
      (await reports.overview(hrAgent, { ...range(), team: [ids.it] })).created,
    ).toBe(0);
  });

  it("lists departments with chain labels: all for admins, their own subtree for agents", async () => {
    const forAdmin = await reports.listReportTeams(admin);
    expect(forAdmin.map((t) => t.label)).toEqual([
      "Service Desk",
      "IT",
      "IT › Network",
      "HR",
    ]);
    expect(
      (await reports.listReportTeams(itAgent)).map((t) => t.label),
    ).toEqual(["IT", "IT › Network"]);
    expect(
      (await reports.listReportTeams(hrAgent)).map((t) => t.label),
    ).toEqual(["HR"]);
  });

  it("shows a wallboard only its departments, and the live page only the viewer's", async () => {
    const openNow = (
      d: Awaited<ReturnType<typeof wallboards.previewWallboard>>,
    ) => d.tiles.find((t) => t.kind === "open_now")?.value;
    const it = await wallboards.createWallboard(admin, {
      name: "IT screen",
      tiles: ["open_now"],
      filters: { team: [ids.it] },
    });
    expect(
      openNow(
        await wallboards.previewWallboard(admin, { id: it.wallboard.id }),
      ),
    ).toBe(2);
    const everything = await wallboards.createWallboard(admin, {
      name: "Everything",
      tiles: ["open_now"],
    });
    expect(
      openNow(
        await wallboards.previewWallboard(admin, {
          id: everything.wallboard.id,
        }),
      ),
    ).toBe(4);
    await expect(
      wallboards.createWallboard(admin, {
        name: "Ghost",
        filters: { team: ["5f0c3f3e-1111-4222-8333-944455556666"] },
      }),
    ).rejects.toMatchObject({
      code: "ValidationFailed",
    });

    expect(openNow(await wallboards.liveBoard(admin))).toBe(4);
    expect(openNow(await wallboards.liveBoard(itAgent))).toBe(3);
    expect(openNow(await wallboards.liveBoard(hrAgent))).toBe(1);
  });
});
