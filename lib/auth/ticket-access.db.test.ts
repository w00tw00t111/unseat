// The ticket access rule, in SQL (ticketAccessWhere) and in JS
// (canSeeTicket), must pick exactly the same tickets for every kind of
// person: admins, team members, parent-team members, sub-team members, an
// agent in no team, assignees and collaborators outside their teams,
// requesters, and the system actors; and confidential tickets, which only
// admins, the system actors, the assignee and collaborators see.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiActor, systemActor, userActor, wallboardActor, workflowActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { teamMembers, teams, ticketCollaborators, tickets, users } from "@/lib/db/schema";
import { NotFound } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const DEFAULT_TEAM = "00000000-0000-4000-8000-00000000c001";

describe("ticket access: SQL and JS agree", { timeout: 120_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let access: typeof import("./ticket-access");
  const people: Record<string, Actor> = {};
  const subject: Record<string, string> = {}; // ticket id -> subject

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    access = await import("./ticket-access");
    db = (await import("@/lib/db/client")).getDb();

    const made = await db
      .insert(users)
      .values([
        { email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" },
        { email: "ivy@acme-robotics.example", name: "Ivy IT", role: "agent" },
        { email: "ian@acme-robotics.example", name: "Ian Infra", role: "agent" },
        { email: "nia@acme-robotics.example", name: "Nia Network", role: "agent" },
        { email: "hal@acme-robotics.example", name: "Hal HR", role: "agent" },
        { email: "nob@acme-robotics.example", name: "Nobody's Team", role: "agent" },
        { email: "pat@example.com", name: "Pat Customer", role: "requester" },
      ])
      .returning();
    const [ada, ivy, ian, nia, hal, nob, pat] = made;
    Object.assign(people, {
      ada: userActor({ id: ada.id, role: "admin" }),
      ivy: userActor({ id: ivy.id, role: "agent" }),
      ian: userActor({ id: ian.id, role: "agent" }),
      nia: userActor({ id: nia.id, role: "agent" }),
      hal: userActor({ id: hal.id, role: "agent" }),
      nob: userActor({ id: nob.id, role: "agent" }),
      pat: userActor({ id: pat.id, role: "requester" }),
      system: systemActor(),
      ai: aiActor(),
      workflow: workflowActor("00000000-0000-4000-8000-0000000000f1"),
      wallboard: wallboardActor("00000000-0000-4000-8000-0000000000f2"),
      apiKey: { type: "api_key", id: "k-1", role: null, scopes: ["tickets:read"] } as Actor,
    });

    // IT > Infrastructure > Network, and HR. Service Desk is the default team from the migration.
    const [it] = await db.insert(teams).values({ name: "IT" }).returning();
    const [infra] = await db.insert(teams).values({ name: "Infrastructure", parentId: it.id }).returning();
    const [network] = await db.insert(teams).values({ name: "Network", parentId: infra.id }).returning();
    const [hr] = await db.insert(teams).values({ name: "HR" }).returning();
    const [old] = await db.insert(teams).values({ name: "Old desk", parentId: hr.id, archivedAt: new Date() }).returning();
    await db.insert(teamMembers).values([
      { teamId: it.id, userId: ivy.id },
      { teamId: infra.id, userId: ian.id, role: "lead" },
      { teamId: network.id, userId: nia.id },
      { teamId: hr.id, userId: hal.id },
    ]);

    const rows = await db
      .insert(tickets)
      .values([
        { subject: "IT ticket", teamId: it.id, requesterId: pat.id },
        { subject: "Infra ticket", teamId: infra.id, requesterId: pat.id },
        { subject: "Network ticket", teamId: network.id, requesterId: pat.id },
        { subject: "HR ticket", teamId: hr.id, requesterId: pat.id },
        { subject: "Old desk ticket", teamId: old.id, requesterId: pat.id, status: "closed" },
        { subject: "Desk ticket", teamId: DEFAULT_TEAM, requesterId: pat.id },
        { subject: "No team ticket", teamId: null, requesterId: pat.id },
        { subject: "HR assigned to Nia", teamId: hr.id, assigneeId: nia.id, requesterId: pat.id },
        { subject: "HR shared with Nob", teamId: hr.id, requesterId: pat.id },
        { subject: "Network shared with Hal", teamId: network.id, requesterId: ada.id },
        { subject: "Secret HR", teamId: hr.id, requesterId: pat.id, confidential: true },
        { subject: "Secret HR for Hal", teamId: hr.id, assigneeId: hal.id, requesterId: pat.id, confidential: true },
        { subject: "Secret network shared with Nob", teamId: network.id, requesterId: pat.id, confidential: true },
        { subject: "Secret no team", teamId: null, requesterId: pat.id, confidential: true },
      ])
      .returning();
    for (const row of rows) subject[row.id] = row.subject;
    const byName = (s: string) => rows.find((r) => r.subject === s)!.id;
    await db.insert(ticketCollaborators).values([
      { ticketId: byName("HR shared with Nob"), userId: nob.id, addedBy: hal.id },
      { ticketId: byName("Network shared with Hal"), userId: hal.id, addedBy: nia.id },
      { ticketId: byName("Secret network shared with Nob"), userId: nob.id, addedBy: ada.id },
    ]);
  }, 120_000);

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
  }, 60_000);

  async function viaSql(actor: Actor): Promise<string[]> {
    const rows = await db.select({ subject: tickets.subject }).from(tickets).where(access.ticketAccessWhere(actor));
    return rows.map((r) => r.subject).sort();
  }

  async function viaJs(actor: Actor): Promise<string[]> {
    const a = await access.loadTicketAccess(actor);
    const all = await db.select().from(tickets);
    const collaborators = await db.select().from(ticketCollaborators);
    return all
      .filter((t) =>
        access.canSeeTicket(a, {
          teamId: t.teamId,
          confidential: t.confidential,
          assigneeId: t.assigneeId,
          requesterId: t.requesterId,
          collaboratorIds: collaborators.filter((c) => c.ticketId === t.id).map((c) => c.userId),
        }),
      )
      .map((t) => t.subject)
      .sort();
  }

  const everything = [
    "Desk ticket",
    "HR assigned to Nia",
    "HR shared with Nob",
    "HR ticket",
    "IT ticket",
    "Infra ticket",
    "Network shared with Hal",
    "Network ticket",
    "No team ticket",
    "Old desk ticket",
    "Secret HR",
    "Secret HR for Hal",
    "Secret network shared with Nob",
    "Secret no team",
  ];

  const expected: Record<string, string[]> = {
    ada: everything,
    system: everything,
    ai: everything,
    workflow: everything,
    // A parent-team member sees the whole subtree, but not its confidential tickets.
    ivy: ["IT ticket", "Infra ticket", "Network shared with Hal", "Network ticket"],
    ian: ["Infra ticket", "Network shared with Hal", "Network ticket"],
    // A sub-team member doesn't see up the tree; an assignee sees outside their team.
    nia: ["HR assigned to Nia", "Network shared with Hal", "Network ticket"],
    // Archived sub-teams still count; a collaborator sees outside their team.
    // A confidential ticket in their own department only as its assignee.
    hal: ["HR assigned to Nia", "HR shared with Nob", "HR ticket", "Network shared with Hal", "Old desk ticket", "Secret HR for Hal"],
    // In no team: only what's shared with them, confidential or not.
    nob: ["HR shared with Nob", "Secret network shared with Nob"],
    // A requester: only their own tickets, and never a confidential one.
    pat: everything.filter((s) => s !== "Network shared with Hal" && !s.startsWith("Secret")),
    wallboard: [],
    apiKey: [],
  };

  for (const [name, list] of Object.entries(expected)) {
    it(`${name}: SQL and JS both give the expected tickets`, async () => {
      expect(await viaSql(people[name])).toEqual(list);
      expect(await viaJs(people[name])).toEqual(list);
    });
  }

  it("answers NotFound, not Forbidden, for a ticket outside access, and lets a collaborator through", async () => {
    const [network] = await db.select().from(tickets).where(access.ticketAccessWhere(people.nia));
    const hrTicket = (await db.select().from(tickets)).find((t) => t.subject === "HR ticket")!;
    const shared = (await db.select().from(tickets)).find((t) => t.subject === "HR shared with Nob")!;
    await expect(access.assertTicketVisible(people.nia, hrTicket)).rejects.toBeInstanceOf(NotFound);
    await expect(access.assertTicketVisible(people.nia, network)).resolves.toBeUndefined();
    await expect(access.assertTicketVisible(people.nob, shared)).resolves.toBeUndefined();
    await expect(access.assertTicketVisible(people.wallboard, shared)).rejects.toBeInstanceOf(NotFound);
  });

  it("treats a ticket as confidential when the flag is left out (fails closed)", async () => {
    const a = await access.loadTicketAccess(people.hal);
    const hr = (await db.select().from(teams)).find((t) => t.name === "HR")!;
    expect(access.canSeeTicket(a, { teamId: hr.id, confidential: false, assigneeId: null, collaboratorIds: [] })).toBe(true);
    expect(access.canSeeTicket(a, { teamId: hr.id, assigneeId: null, collaboratorIds: [] })).toBe(false);
    // assertTicketVisible reads the flag itself when it isn't passed.
    const plain = (await db.select().from(tickets)).find((t) => t.subject === "HR ticket")!;
    const secret = (await db.select().from(tickets)).find((t) => t.subject === "Secret HR")!;
    await expect(access.assertTicketVisible(people.hal, { id: plain.id, teamId: plain.teamId, assigneeId: null })).resolves.toBeUndefined();
    await expect(access.assertTicketVisible(people.hal, { id: secret.id, teamId: secret.teamId, assigneeId: null })).rejects.toBeInstanceOf(NotFound);
  });

  it("follows the tree when a team moves", async () => {
    // Move Network out from under IT: Ivy (IT) stops seeing it, Nia keeps it.
    const network = (await db.select().from(teams)).find((t) => t.name === "Network")!;
    const { eq } = await import("drizzle-orm");
    await db.update(teams).set({ parentId: null }).where(eq(teams.id, network.id));
    expect(await viaSql(people.ivy)).toEqual(["IT ticket", "Infra ticket"]);
    expect(await viaJs(people.ivy)).toEqual(["IT ticket", "Infra ticket"]);
    expect(await viaSql(people.nia)).toContain("Network ticket");
    const infra = (await db.select().from(teams)).find((t) => t.name === "Infrastructure")!;
    await db.update(teams).set({ parentId: infra.id }).where(eq(teams.id, network.id));
  });
});
