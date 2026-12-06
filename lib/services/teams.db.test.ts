// The departments service against a real Postgres: the tree guards, archive
// rules, the default department, members and leads, the audit log, and new
// staff landing in the default department.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { adminEvents, teamMembers, teams, tickets, users } from "@/lib/db/schema";
import { Conflict, Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

// Invites send a magic link; nothing to send in a test.
vi.mock("@/lib/auth/auth-email", () => ({ canSendAuthEmail: () => false }));

const run = promisify(execFile);
const DESK = "00000000-0000-4000-8000-00000000c001";

describe("departments service", { timeout: 120_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let svc: typeof import("./teams");
  let ada: Actor;
  let kim: Actor;
  let requesterId: string;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    svc = await import("./teams");
    db = (await import("@/lib/db/client")).getDb();
    const [a, k, r] = await db
      .insert(users)
      .values([
        { email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" },
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
        { email: "pat@example.com", name: "Pat Customer", role: "requester" },
      ])
      .returning();
    ada = userActor({ id: a.id, role: "admin" });
    kim = userActor({ id: k.id, role: "agent" });
    requesterId = r.id;
  }, 120_000);

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
  }, 60_000);

  it("starts with the default department", async () => {
    const list = await svc.listTeams(kim);
    expect(list).toMatchObject([{ id: DESK, name: "Service Desk", isDefault: true, depth: 0, label: "Service Desk" }]);
    expect(await svc.defaultTeamId()).toBe(DESK);
  });

  it("lets only admins change departments", async () => {
    await expect(svc.createTeam(kim, { name: "Sneaky" })).rejects.toBeInstanceOf(Forbidden);
    await expect(svc.addMember(kim, { teamId: DESK, userId: kim.id! })).rejects.toBeInstanceOf(Forbidden);
  });

  describe("the tree", () => {
    let it_: string, infra: string, network: string, hr: string;

    it("builds IT › Infrastructure › Network and HR, with labels", async () => {
      it_ = (await svc.createTeam(ada, { name: "IT" })).id;
      infra = (await svc.createTeam(ada, { name: "Infrastructure", parentId: it_ })).id;
      network = (await svc.createTeam(ada, { name: "Network", parentId: infra })).id;
      hr = (await svc.createTeam(ada, { name: "HR" })).id;
      const labels = (await svc.listTeams(ada)).map((t) => t.label);
      expect(labels).toEqual(["Service Desk", "IT", "IT › Infrastructure", "IT › Infrastructure › Network", "HR"]);
      expect((await svc.subtreeIds([it_])).sort()).toEqual([it_, infra, network].sort());
    });

    it("refuses a fourth level, a loop and a duplicate name among siblings", async () => {
      await expect(svc.createTeam(ada, { name: "Too deep", parentId: network })).rejects.toBeInstanceOf(ValidationFailed);
      await expect(svc.updateTeam(ada, { id: it_, parentId: network })).rejects.toBeInstanceOf(ValidationFailed);
      await expect(svc.updateTeam(ada, { id: it_, parentId: hr })).rejects.toBeInstanceOf(ValidationFailed); // IT is 3 deep already
      await expect(svc.createTeam(ada, { name: "network", parentId: infra })).rejects.toBeInstanceOf(ValidationFailed);
      // The same name under another parent is fine.
      const other = await svc.createTeam(ada, { name: "Network", parentId: hr });
      expect(other.label).toBe("HR › Network");
      await svc.archiveTeam(ada, { id: other.id });
    });

    it("moves and renames a department, and logs it", async () => {
      await svc.updateTeam(ada, { id: network, parentId: it_, name: "Networking" });
      expect((await svc.getTeam(ada, { id: network })).label).toBe("IT › Networking");
      const [event] = await db.select().from(adminEvents).where(and(eq(adminEvents.entity, "team"), eq(adminEvents.entityId, network), eq(adminEvents.type, "team_updated")));
      expect(event).toMatchObject({ oldValue: { name: "Network", parentId: infra }, newValue: { name: "Networking", parentId: it_ } });
    });

    it("archives only when nothing open is left, never the default, and restores", async () => {
      await expect(svc.archiveTeam(ada, { id: DESK })).rejects.toBeInstanceOf(Conflict);
      await expect(svc.archiveTeam(ada, { id: it_ })).rejects.toThrow("sub-departments"); // active children
      const [t] = await db.insert(tickets).values({ subject: "Router down", teamId: infra, requesterId }).returning();
      await expect(svc.archiveTeam(ada, { id: infra })).rejects.toThrow("1 open ticket");
      await db.update(tickets).set({ status: "resolved" }).where(eq(tickets.id, t.id));
      const archived = await svc.archiveTeam(ada, { id: infra });
      expect(archived.archived).toBe(true);
      expect((await svc.listTeams(ada)).map((x) => x.id)).not.toContain(infra);
      expect((await svc.listTeams(ada, { includeArchived: true })).map((x) => x.id)).toContain(infra);
      await expect(svc.createTeam(ada, { name: "Under archived", parentId: infra })).rejects.toBeInstanceOf(ValidationFailed);
      await svc.restoreTeam(ada, { id: infra });
      expect((await svc.getTeam(ada, { id: infra })).archived).toBe(false);
    });

    it("changes the default department", async () => {
      await svc.setDefaultTeam(ada, { id: hr });
      expect(await svc.defaultTeamId()).toBe(hr);
      expect((await db.select().from(teams).where(eq(teams.isDefault, true))).map((t) => t.id)).toEqual([hr]);
      await svc.setDefaultTeam(ada, { id: DESK });
    });

    it("adds members, makes a lead, removes them, and logs each step", async () => {
      await svc.addMember(ada, { teamId: hr, userId: kim.id! });
      await svc.setMemberRole(ada, { teamId: hr, userId: kim.id!, role: "lead" });
      expect((await svc.getTeam(ada, { id: hr })).members).toEqual([{ userId: kim.id, name: "Kim Agent", email: "kim@acme-robotics.example", role: "lead" }]);
      expect(await svc.teamLeadIds(hr)).toEqual([kim.id]);
      await expect(svc.addMember(ada, { teamId: hr, userId: requesterId })).rejects.toBeInstanceOf(ValidationFailed);
      await svc.removeMember(ada, { teamId: hr, userId: kim.id! });
      await expect(svc.setMemberRole(ada, { teamId: hr, userId: kim.id!, role: "member" })).rejects.toBeInstanceOf(NotFound);
      const types = (await db.select().from(adminEvents).where(and(eq(adminEvents.entity, "team"), eq(adminEvents.entityId, hr)))).map((e) => e.type);
      expect(types).toEqual(expect.arrayContaining(["team_created", "team_member_added", "team_member_role_changed", "team_member_removed"]));
    });

    it("sets exactly which departments someone is in", async () => {
      const after = await svc.setUserTeams(ada, { userId: kim.id!, teamIds: [hr, it_] });
      expect(after.map((t) => t.name).sort()).toEqual(["HR", "IT"]);
      expect((await svc.teamIdsOfUser(kim.id!)).sort()).toEqual([hr, it_].sort());
    });
  });

  describe("new staff", () => {
    it("joins the default department when invited without a choice, or the departments picked", async () => {
      const users_ = await import("./users");
      const plain = await users_.invite(ada, { email: "new1@acme-robotics.example", name: "New One", role: "agent" });
      expect(await svc.teamIdsOfUser(plain.user.id)).toEqual([DESK]);
      const hr = (await svc.listTeams(ada)).find((t) => t.name === "HR")!.id;
      const picked = await users_.invite(ada, { email: "new2@acme-robotics.example", name: "New Two", role: "agent", teamIds: [hr] });
      expect(await svc.teamIdsOfUser(picked.user.id)).toEqual([hr]);
    });

    it("puts a requester promoted to agent in the default department, and takes a demoted agent out", async () => {
      const users_ = await import("./users");
      await users_.changeRole(ada, { userId: requesterId, role: "agent" });
      expect(await svc.teamIdsOfUser(requesterId)).toEqual([DESK]);
      await users_.changeRole(ada, { userId: requesterId, role: "requester" });
      expect(await db.select().from(teamMembers).where(eq(teamMembers.userId, requesterId))).toEqual([]);
    });
  });
});
