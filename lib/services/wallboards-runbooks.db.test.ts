// Wallboards and HR Runbooks against a real Postgres: a board takes the
// runbook filters like the reports do (Rule 7), leaves runbook task tickets
// out unless asked, and still shows only the departments stored on it (D174).

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userActor, wallboardActor, type Actor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { runbooks, teams, tickets, users } from "@/lib/db/schema";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const HOUR = 3_600_000;

describe("wallboards with runbook filters", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let wb: typeof import("./wallboards");
  let admin: Actor;
  const ids = { it: "", hr: "" };

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    wb = await import("./wallboards");
    db = (await import("@/lib/db/client")).getDb();

    const [a, r] = await db
      .insert(users)
      .values([
        { email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" },
        { email: "people@acme-robotics.example", name: "People Team", role: "requester" },
      ])
      .returning({ id: users.id });
    admin = userActor({ id: a.id, role: "admin" });
    const [it, hr] = await db.insert(teams).values([{ name: "IT" }, { name: "HR" }]).returning({ id: teams.id });
    Object.assign(ids, { it: it.id, hr: hr.id });

    /** An open runbook ticket with open task tickets, all in one department. */
    async function makeRunbook(kind: "onboarding" | "offboarding", teamId: string, taskDue: Date[], confidential = false) {
      const [ticket] = await db
        .insert(tickets)
        .values({ subject: `${kind} runbook`, status: "open", requesterId: r.id, teamId, createdVia: "runbook", confidential })
        .returning({ id: tickets.id });
      const [runbook] = await db
        .insert(runbooks)
        .values({ ticketId: ticket.id, kind, state: "active", subject: { name: "Sam Example" }, anchorDate: "2026-12-01", startedAt: new Date() })
        .returning({ id: runbooks.id });
      await db.update(tickets).set({ runbookId: runbook.id }).where(eq(tickets.id, ticket.id));
      await db.insert(tickets).values(
        taskDue.map((dueAt, n) => ({
          subject: `Step ${n + 1}`,
          status: "open" as const,
          requesterId: r.id,
          teamId,
          runbookId: runbook.id,
          taskKey: `step_${n + 1}`,
          dueAt,
          createdVia: "runbook" as const,
          confidential,
        })),
      );
    }
    const past = new Date(Date.now() - HOUR);
    const future = new Date(Date.now() + 48 * HOUR);
    // IT: an onboarding with 3 open steps (one overdue), and a confidential offboarding with 1 overdue step.
    await makeRunbook("onboarding", it.id, [past, future, future]);
    await makeRunbook("offboarding", it.id, [past], true);
    // HR: an onboarding with 2 open steps, both overdue.
    await makeRunbook("onboarding", hr.id, [past, past]);
    // And an ordinary emailed ticket in IT.
    await db.insert(tickets).values({ subject: "Printer jam", status: "open", requesterId: r.id, teamId: it.id });
  });

  afterAll(async () => {
    await temp?.drop();
  });

  const openNow = async (filters: Parameters<typeof wb.createWallboard>[1]["filters"]) => {
    const { wallboard } = await wb.createWallboard(admin, { name: "Board", tiles: ["open_now"], filters });
    return (await wb.wallboardData(wallboardActor(wallboard.id), wallboard.id)).tiles[0].value;
  };

  it("leaves runbook tasks off a board unless its filter asks for them", async () => {
    // 3 runbook tickets and the emailed one; no task tickets.
    expect(await openNow({})).toBe(4);
    expect(await openNow({ isRunbookTask: true })).toBe(6);
    expect(await openNow({ isRunbookTask: "any" })).toBe(10);
  });

  it("takes every runbook filter", async () => {
    expect(await openNow({ isRunbookTask: true, due: "overdue" })).toBe(4);
    expect(await openNow({ isRunbookTask: true, runbookKind: ["offboarding"] })).toBe(1);
    expect(await openNow({ runbookState: ["active"] })).toBe(3);
    expect(await openNow({ createdVia: ["runbook"] })).toBe(3);
    expect(await openNow({ confidential: false, createdVia: ["runbook"] })).toBe(2);
    await expect(wb.createWallboard(admin, { name: "Bad", filters: { runbookKind: ["sideboarding"] } as never })).rejects.toMatchObject({ code: "ValidationFailed" });
    await expect(wb.createWallboard(admin, { name: "Bad", filters: { due: "soon" } as never })).rejects.toMatchObject({ code: "ValidationFailed" });
  });

  it("still shows only the departments stored on the board (D174)", async () => {
    expect(await openNow({ team: [ids.it], isRunbookTask: true, due: "overdue" })).toBe(2);
    expect(await openNow({ team: [ids.hr], isRunbookTask: true, due: "overdue" })).toBe(2);
    expect(await openNow({ team: [ids.hr], runbookKind: ["offboarding"] })).toBe(0);
    // Stored and read back as saved.
    const { wallboard } = await wb.createWallboard(admin, { name: "HR overdue", tiles: ["open_now"], filters: { team: [ids.hr], isRunbookTask: true, due: "overdue" } });
    expect(wallboard.filters).toEqual({ team: [ids.hr], isRunbookTask: true, due: "overdue" });
  });
});
