// AI routing to a department, mock provider and a real Postgres. Off unless
// an admin turns it on; when on, triage may move a ticket that is still on
// the default department to an active one (a ticket field only, Rule 8),
// and leaves a ticket a person or workflow already moved.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemActor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { messages, teamMembers, teams, ticketEvents, tickets } from "@/lib/db/schema";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

describe("AI routing to a department", { timeout: 120_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let pipeline: typeof import("./pipeline");
  let ticketsService: typeof import("@/lib/services/tickets");
  let settings: typeof import("@/lib/settings");
  const ids = { desk: "", it: "", network: "", hr: "" };

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-ai-teams-"));
    Object.assign(process.env, {
      DATABASE_URL: temp.url,
      AI_PROVIDER: "mock",
      APP_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
      APP_URL: "https://help.acme-robotics.example",
      SUPPORT_EMAIL: "help@acme-robotics.example",
      EMAIL_DRIVER: "capture",
      EMAIL_OUTBOX_DIR: path.join(dataDir, "outbox"),
      BLOB_DRIVER: "local",
      BLOB_LOCAL_DIR: path.join(dataDir, "blob"),
    });
    pipeline = await import("./pipeline");
    ticketsService = await import("@/lib/services/tickets");
    settings = await import("@/lib/settings");
    db = (await import("@/lib/db/client")).getDb();

    // "Service Desk" (the default, from the migration), IT › Network, HR, and an archived Facilities.
    const [desk] = await db.select().from(teams).where(eq(teams.isDefault, true));
    const [it] = await db.insert(teams).values({ name: "IT" }).returning();
    const [network] = await db.insert(teams).values({ name: "Network", parentId: it.id }).returning();
    const [hr] = await db.insert(teams).values({ name: "HR" }).returning();
    await db.insert(teams).values({ name: "Facilities", archivedAt: new Date() });
    Object.assign(ids, { desk: desk.id, it: it.id, network: network.id, hr: hr.id });
  }, 180_000);

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
    delete process.env.AI_PROVIDER;
  }, 60_000);

  async function setRouting(routeToTeam: boolean) {
    const current = await settings.getSetting("ai");
    await settings.setSetting("ai", { ...current, routeToTeam });
  }

  async function newTicket(subject: string, bodyText: string) {
    const dto = await ticketsService.create(systemActor(), { subject, bodyText, requesterEmail: "jordan@customer.example", requesterName: "Jordan Lee" });
    const [row] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, dto.number));
    const [message] = await db.select({ id: messages.id }).from(messages).where(eq(messages.ticketId, row.id));
    return { number: dto.number, ticketId: row.id, messageId: message.id };
  }

  async function triage(t: { ticketId: string; messageId: string }) {
    const result = await pipeline.runAiPipeline({ ticketId: t.ticketId, messageId: t.messageId, trigger: "ticket.created" });
    expect(result.status).toBe("done");
    const [ticket] = await db.select().from(tickets).where(eq(tickets.id, t.ticketId));
    const steps = await db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, t.ticketId), eq(ticketEvents.type, "ai_step")));
    const meta = steps.find((e) => (e.meta as { step?: string }).step === "triage")!.meta as Record<string, unknown>;
    const moves = await db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, t.ticketId), eq(ticketEvents.type, "field_changed"), eq(ticketEvents.field, "team")));
    return { teamId: ticket.teamId, meta, moves, changedFields: result.changedFields };
  }

  it("leaves the department alone while routing is off (the default)", async () => {
    await setRouting(false);
    const t = await newTicket("Network switch down", "The Network switch in room 4 has no lights.");
    const { teamId, moves, meta } = await triage(t);
    expect(teamId).toBe(ids.desk);
    expect(moves).toHaveLength(0);
    expect(meta).not.toHaveProperty("rejectedTeam");
  });

  it("moves a new ticket to the department whose work it is, recorded as the AI", async () => {
    await setRouting(true);
    const t = await newTicket("Network switch down", "The Network switch in room 4 has no lights.");
    const { teamId, moves, changedFields } = await triage(t);
    expect(teamId).toBe(ids.network);
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ actorType: "ai", oldValue: ids.desk, newValue: ids.network });
    // field.changed workflows run after the AI, like for any other field.
    expect(changedFields).toContain("team");
  });

  it("keeps a ticket a person or workflow already moved, and says so", async () => {
    await setRouting(true);
    const t = await newTicket("Network access for a new starter", "HR asked for Network access for our new starter.");
    await ticketsService.update(systemActor(), { number: t.number, teamId: ids.hr });
    const { teamId, moves, meta } = await triage(t);
    expect(teamId).toBe(ids.hr);
    expect(moves.filter((m) => m.actorType === "ai")).toHaveLength(0);
    expect(meta.teamRouting).toBe("Already routed");
  });

  it("never touches departments or who is in them", async () => {
    await setRouting(true);
    const before = { teams: (await db.select().from(teams)).length, members: (await db.select().from(teamMembers)).length };
    await triage(await newTicket("Facilities: broken chair", "Please ask Facilities or a brand new Furniture team to fix my chair."));
    expect((await db.select().from(teams)).length).toBe(before.teams);
    expect((await db.select().from(teamMembers)).length).toBe(before.members);
  });
});
