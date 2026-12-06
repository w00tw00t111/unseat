// Tickets and teams (departments) against a real Postgres: every tickets
// call hides another team's ticket as "not found", people added to a ticket
// can see it, @mentions add people, moves warn and keep the assignee, and
// nobody is emailed about a ticket they can't see.
//
// The teams: IT with a sub-team Network, and HR. Ivy is in IT (so she sees
// Network too), Nina in Network, Hana in HR, Noel in no team.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildEml, type DevInboundJson } from "@/lib/adapters/email/dev-inbound";
import { readOutbox } from "@/lib/adapters/email/capture";
import { systemActor, userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { jobs, notifications, teamMembers, teams, ticketCollaborators, ticketEvents, tickets, users } from "@/lib/db/schema";
import { NotFound, ValidationFailed } from "@/lib/errors";
import { parseEml } from "@/lib/email/parse-eml";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const SUPPORT = "help@acme-robotics.example";
const DEFAULT_TEAM = "00000000-0000-4000-8000-00000000c001";

async function expectNotFound(promise: Promise<unknown>) {
  await expect(promise).rejects.toBeInstanceOf(NotFound);
}

describe("tickets and teams", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let svc: typeof import("./tickets");
  let collab: typeof import("./collaborators");
  let ticketTeams: typeof import("./ticket-teams");
  let files: typeof import("./attachments");
  let intake: typeof import("./intake");
  let notify: typeof import("./notifications");

  let admin: Actor;
  const people: Record<"ivy" | "nina" | "hana" | "noel", { id: string; actor: Actor }> = {} as never;
  const team: Record<"it" | "network" | "hr" | "old", string> = {} as never;

  async function addPerson(key: keyof typeof people, name: string, teamId: string | null) {
    const [u] = await db.insert(users).values({ email: `${key}@acme-robotics.example`, name, role: "agent" }).returning();
    if (teamId) await db.insert(teamMembers).values({ teamId, userId: u.id });
    people[key] = { id: u.id, actor: userActor({ id: u.id, role: "agent" }) };
  }

  /** A ticket (made by the admin) moved straight into a team. */
  async function ticketIn(teamId: string, subject: string, assigneeId: string | null = null) {
    const t = await svc.create(admin, { subject, bodyText: "Details", requesterEmail: "lena@northwind-labs.example" });
    await db.update(tickets).set({ teamId, assigneeId }).where(eq(tickets.number, t.number));
    const [row] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, t.number));
    return { number: t.number, id: row.id };
  }

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-ticket-teams-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.BLOB_DRIVER = "local";
    process.env.BLOB_LOCAL_DIR = path.join(dataDir, "blob");
    process.env.SUPPORT_EMAIL = SUPPORT;
    svc = await import("./tickets");
    collab = await import("./collaborators");
    ticketTeams = await import("./ticket-teams");
    files = await import("./attachments");
    intake = await import("./intake");
    notify = await import("./notifications");
    db = (await import("@/lib/db/client")).getDb();

    const [a] = await db.insert(users).values({ email: "dana@acme-robotics.example", name: "Dana Admin", role: "admin" }).returning();
    admin = userActor({ id: a.id, role: "admin" });
    const [it] = await db.insert(teams).values({ name: "IT", position: 1 }).returning();
    const [network] = await db.insert(teams).values({ name: "Network", parentId: it.id }).returning();
    const [hr] = await db.insert(teams).values({ name: "HR", position: 2 }).returning();
    const [old] = await db.insert(teams).values({ name: "Facilities", position: 3, archivedAt: new Date() }).returning();
    Object.assign(team, { it: it.id, network: network.id, hr: hr.id, old: old.id });
    await addPerson("ivy", "Ivy Lead", it.id);
    await addPerson("nina", "Nina Network", network.id);
    await addPerson("hana", "Hana HR", hr.id);
    await addPerson("noel", "Noel Nobody", null);
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("hides another team's ticket from every tickets call, as not found", async () => {
    const t = await ticketIn(team.network, "Switch in room 4 is down");
    const hana = people.hana.actor;

    await expectNotFound(svc.get(hana, { number: t.number }));
    await expectNotFound(svc.listMessages(hana, { number: t.number }));
    await expectNotFound(svc.timeline(hana, { number: t.number }));
    await expectNotFound(svc.update(hana, { number: t.number, priority: "high" }));
    await expectNotFound(svc.reply(hana, { number: t.number, bodyText: "On it" }));
    await expectNotFound(svc.addNote(hana, { number: t.number, bodyText: "Checking" }));
    await expectNotFound(collab.listCollaborators(hana, { number: t.number }));
    await expectNotFound(collab.addCollaborator(hana, { number: t.number, userId: people.hana.id }));
    await expectNotFound(collab.removeCollaborator(hana, { number: t.number, userId: people.nina.id }));
    await expectNotFound(ticketTeams.teamsKeepingAccess(hana, { number: t.number }));
    await expectNotFound(
      files.uploadAttachment(hana, { ticketNumber: t.number, filename: "log.txt", contentType: "text/plain", data: Buffer.from("x") }),
    );
    // The same message as a number that doesn't exist, so nothing leaks.
    await expect(svc.get(hana, { number: t.number })).rejects.toThrow(`Ticket #${t.number} not found`);

    // Lists and search leave it out, even searched by its number.
    const listed = await svc.list(hana, { search: `#${t.number}` });
    expect(listed.items).toHaveLength(0);
    expect((await svc.list(hana, {})).items.map((i) => i.number)).not.toContain(t.number);

    // Its own team and the parent team see it; the admin sees everything.
    expect((await svc.get(people.nina.actor, { number: t.number })).team).toEqual({ id: team.network, name: "Network" });
    await expect(svc.get(people.ivy.actor, { number: t.number })).resolves.toBeTruthy();
    expect((await svc.list(people.ivy.actor, { search: `#${t.number}` })).items).toHaveLength(1);
    await expect(svc.get(admin, { number: t.number })).resolves.toBeTruthy();

    // A sub-team member doesn't see the parent team's tickets.
    const itOnly = await ticketIn(team.it, "Laptop refresh for the IT team");
    await expectNotFound(svc.get(people.nina.actor, { number: itOnly.number }));
  });

  it("hides files on another team's ticket", async () => {
    const t = await ticketIn(team.network, "Firewall rule export");
    const file = await files.uploadAttachment(people.nina.actor, {
      ticketNumber: t.number,
      filename: "rules.txt",
      contentType: "text/plain",
      data: Buffer.from("allow 443"),
    });
    await svc.addNote(people.nina.actor, { number: t.number, bodyText: "Export attached", attachmentIds: [file.id] });
    await expect(files.openAttachment(people.ivy.actor, { id: file.id })).resolves.toBeTruthy();
    await expect(files.openAttachment(people.hana.actor, { id: file.id })).rejects.toThrow("File not found");
  });

  it("an agent in no team sees only tickets assigned to them or shared with them", async () => {
    const mine = await ticketIn(team.hr, "Payslip question", people.noel.id);
    const other = await ticketIn(team.hr, "Holiday request");
    const numbers = (await svc.list(people.noel.actor, {})).items.map((i) => i.number);
    expect(numbers).toContain(mine.number);
    expect(numbers).not.toContain(other.number);
  });

  it("people added to a ticket can see it; each add and remove is an event, and they're emailed once", async () => {
    const t = await ticketIn(team.network, "VPN drops every hour");
    await expectNotFound(svc.get(people.hana.actor, { number: t.number }));

    expect(await collab.addCollaborator(people.nina.actor, { number: t.number, userId: people.hana.id })).toEqual({ added: true });
    expect(await collab.addCollaborator(people.nina.actor, { number: t.number, userId: people.hana.id })).toEqual({ added: false });
    await expect(svc.get(people.hana.actor, { number: t.number })).resolves.toBeTruthy();
    expect((await svc.list(people.hana.actor, {})).items.map((i) => i.number)).toContain(t.number);
    expect(await collab.listCollaborators(people.nina.actor, { number: t.number })).toMatchObject([
      { id: people.hana.id, name: "Hana HR", addedBy: { id: people.nina.id, name: "Nina Network" } },
    ]);

    // Removed: gone again. Added again: no second email.
    expect(await collab.removeCollaborator(people.nina.actor, { number: t.number, userId: people.hana.id })).toEqual({ removed: true });
    await expectNotFound(svc.get(people.hana.actor, { number: t.number }));
    await collab.addCollaborator(people.nina.actor, { number: t.number, userId: people.hana.id });

    const events = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, t.id));
    expect(events.filter((e) => e.type === "collaborator_added")).toHaveLength(2);
    expect(events.filter((e) => e.type === "collaborator_removed")).toMatchObject([{ oldValue: people.hana.id, meta: { name: "Hana HR" } }]);
    const sent = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.ticketId, t.id), eq(notifications.userId, people.hana.id)));
    expect(sent).toMatchObject([{ type: "collaborator_added" }]);

    // Only agents and admins can be added; anyone may take themselves off.
    const [requester] = await db.select({ id: users.id }).from(users).where(eq(users.email, "lena@northwind-labs.example"));
    await expect(collab.addCollaborator(people.nina.actor, { number: t.number, userId: requester.id })).rejects.toBeInstanceOf(ValidationFailed);
    expect(await collab.removeCollaborator(people.hana.actor, { number: t.number, userId: people.hana.id })).toEqual({ removed: true });
  });

  it("an @mention in a note adds that agent", async () => {
    const t = await ticketIn(team.network, "Printer on floor 2 jams");
    const result = await svc.addNote(people.nina.actor, { number: t.number, bodyText: "@Hana HR can you tell the team? Mail ivy@acme-robotics.example too." });
    expect(result.mentioned).toEqual([{ id: people.hana.id, name: "Hana HR" }]);
    await expect(svc.get(people.hana.actor, { number: t.number })).resolves.toBeTruthy();
    const [rows] = await db
      .select()
      .from(ticketCollaborators)
      .where(and(eq(ticketCollaborators.ticketId, t.id), eq(ticketCollaborators.userId, people.hana.id)));
    expect(rows.addedBy).toBe(people.nina.id);
    // An email address isn't a mention: Ivy wasn't added.
    expect((await collab.listCollaborators(admin, { number: t.number })).map((c) => c.id)).toEqual([people.hana.id]);
  });

  it("moving a ticket: an event with names, the assignee kept, and the mover told when they lose sight of it", async () => {
    const t = await ticketIn(team.network, "Wi-Fi in the warehouse", people.ivy.id);

    expect(await ticketTeams.teamsKeepingAccess(people.nina.actor, { number: t.number })).toEqual([team.network]);
    expect(await ticketTeams.teamsKeepingAccess(people.ivy.actor, { number: t.number })).toBe("all"); // the assignee
    expect(await ticketTeams.teamsKeepingAccess(admin, { number: t.number })).toBe("all");

    await expect(svc.update(people.nina.actor, { number: t.number, teamId: team.old })).rejects.toBeInstanceOf(ValidationFailed);

    const moved = await svc.update(people.nina.actor, { number: t.number, teamId: team.hr });
    expect(moved).toMatchObject({ visible: false, team: { id: team.hr, name: "HR" }, assignee: { id: people.ivy.id } });
    await expectNotFound(svc.get(people.nina.actor, { number: t.number }));
    await expect(svc.get(people.hana.actor, { number: t.number })).resolves.toBeTruthy();
    await expect(svc.get(people.ivy.actor, { number: t.number })).resolves.toBeTruthy();

    const [event] = await db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, t.id), eq(ticketEvents.field, "team")));
    expect(event).toMatchObject({
      type: "field_changed",
      oldValue: team.network,
      newValue: team.hr,
      meta: { oldName: "Network", newName: "HR" },
    });
    // field.changed workflows see the move as a change to "team".
    const payloads = (await db.select({ payload: jobs.payload }).from(jobs).where(eq(jobs.type, "workflows.run"))).map(
      (j) => j.payload as { ticketId: string; changes: Record<string, { from: unknown; to: unknown }> },
    );
    expect(payloads.find((p) => p.ticketId === t.id)?.changes.team).toEqual({ from: team.network, to: team.hr });

    // A move the mover keeps sight of says so.
    const back = await svc.update(people.ivy.actor, { number: t.number, teamId: team.network });
    expect(back.visible).toBe(true);
  });

  it("lists the ticket team's members first in the assignee picker", async () => {
    const list = await svc.listAssignees(admin, { teamId: team.hr });
    expect(list[0]).toMatchObject({ id: people.hana.id, inTeam: true });
    expect(list.filter((p) => p.inTeam).map((p) => p.id)).toEqual([people.hana.id]);
    expect((await svc.listAssignees(admin)).every((p) => !p.inTeam)).toBe(true);
  });

  it("never emails someone about a ticket they can't see", async () => {
    const t = await ticketIn(team.network, "Core switch firmware");
    const queued = await db.transaction((tx) =>
      notify.queueAgentNotification(tx, {
        userId: people.hana.id,
        ticketId: t.id,
        ticketNumber: t.number,
        type: "assigned",
        idempotencyKey: `test:${t.id}:hana`,
      }),
    );
    expect(queued).toBeNull();

    // Queued while Nina could see it, then moved away before sending: skipped.
    const jobId = await db.transaction((tx) =>
      notify.queueAgentNotification(tx, {
        userId: people.nina.id,
        ticketId: t.id,
        ticketNumber: t.number,
        type: "requester_replied",
        idempotencyKey: `test:${t.id}:nina`,
      }),
    );
    expect(jobId).not.toBeNull();
    await db.update(tickets).set({ teamId: team.hr }).where(eq(tickets.id, t.id));
    const [row] = await db.select().from(notifications).where(eq(notifications.idempotencyKey, `test:${t.id}:nina`));
    const before = (await readOutbox()).length;
    await notify.deliverNotification(row.id);
    expect((await readOutbox()).length).toBe(before);
    const [after] = await db.select().from(notifications).where(eq(notifications.id, row.id));
    expect(after.meta).toMatchObject({ skipped: "no_access" });
  });

  it("says in one line why someone got an SLA email, and nothing when no reason is given", async () => {
    const t = await ticketIn(team.it, "Server room too warm");
    const send = async (userId: string, key: string, reason?: Parameters<typeof notify.queueAgentNotification>[1]["reason"]) => {
      await db.transaction((tx) =>
        notify.queueAgentNotification(tx, { userId, ticketId: t.id, ticketNumber: t.number, type: "sla_breached", idempotencyKey: key, reason }),
      );
      const [row] = await db.select().from(notifications).where(eq(notifications.idempotencyKey, key));
      const before = (await readOutbox()).length;
      await notify.deliverNotification(row.id);
      const mail = (await readOutbox()).slice(before);
      expect(mail).toHaveLength(1);
      return mail[0].text.split("\n").slice(0, 2);
    };
    expect(await send(people.ivy.id, `reason:${t.id}:lead`, { kind: "department_lead", department: "IT" })).toEqual([
      "A ticket has breached its SLA.",
      "You're getting this as a lead of the IT department.",
    ]);
    const [{ id: danaId }] = await db.select({ id: users.id }).from(users).where(eq(users.email, "dana@acme-robotics.example"));
    expect(await send(danaId, `reason:${t.id}:admin`, { kind: "admin" })).toEqual(["A ticket has breached its SLA.", "You're getting this as an admin."]);
    await db.update(tickets).set({ assigneeId: people.nina.id }).where(eq(tickets.id, t.id));
    expect(await send(people.nina.id, `reason:${t.id}:assignee`, { kind: "assignee" })).toEqual([
      "A ticket has breached its SLA.",
      "You're getting this as the ticket's assignee.",
    ]);
    // No reason: the email starts as it always has, intro then a blank line.
    expect(await send(people.ivy.id, `reason:${t.id}:none`)).toEqual(["A ticket has breached its SLA.", ""]);
  });

  it("new tickets start in the default team, or the agent's first team", async () => {
    const email = await intake.receiveEmail(systemActor(), await parseEml(buildEml({ from: "omar@northwind-labs.example", to: SUPPORT, subject: "Badge reader broken", text: "Front door." } as DevInboundJson)));
    if (email.status !== "stored") throw new Error(`expected stored, got ${email.status}`);
    const [fromEmail] = await db.select({ teamId: tickets.teamId }).from(tickets).where(eq(tickets.id, email.ticketId));
    expect(fromEmail.teamId).toBe(DEFAULT_TEAM);

    const byNina = await svc.create(people.nina.actor, { subject: "Opened for a caller", requesterEmail: "omar@northwind-labs.example" });
    expect(byNina.team?.id).toBe(team.network);
    const byNoel = await svc.create(people.noel.actor, { subject: "Opened by someone in no team", requesterEmail: "omar@northwind-labs.example" });
    expect(byNoel.team?.id).toBe(DEFAULT_TEAM);
    // Noel is in no team, so he's added to the ticket he opened and keeps seeing it.
    expect((await collab.listCollaborators(people.noel.actor, { number: byNoel.number })).map((c) => c.id)).toEqual([people.noel.id]);
    expect((await collab.listCollaborators(people.nina.actor, { number: byNina.number })).map((c) => c.id)).toEqual([]);
  });

  it("an emailed agent reply only counts if the agent can still see the ticket", async () => {
    const t = await ticketIn(team.network, "Patch panel labels");
    await collab.addCollaborator(people.nina.actor, { number: t.number, userId: people.hana.id });
    const [notice] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.ticketId, t.id), eq(notifications.userId, people.hana.id)));
    // Hana is taken off the ticket, then answers the email she got.
    await collab.removeCollaborator(people.nina.actor, { number: t.number, userId: people.hana.id });
    const before = (await readOutbox()).length;
    const reply = await intake.receiveEmail(
      systemActor(),
      await parseEml(
        buildEml({
          from: "hana@acme-robotics.example",
          to: SUPPORT,
          subject: `Re: [#${t.number}] Patch panel labels`,
          text: "Done.",
          inReplyTo: notice.emailMessageId,
          references: [notice.emailMessageId],
        } as DevInboundJson),
      ),
    );
    expect(reply).toMatchObject({ status: "stored", agentReply: "unverified" });
    expect((await readOutbox()).length).toBe(before);
  });
});
