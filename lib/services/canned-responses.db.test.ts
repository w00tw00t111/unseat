// Canned responses against a real Postgres: who sees which (everyone, a
// department and the ones below it, personal), who may change them, and
// placeholders filled from a ticket the agent can see.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiActor, userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { adminEvents, cannedResponses, teamMembers, teams, users } from "@/lib/db/schema";
import { Conflict, Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const DEFAULT_TEAM = "00000000-0000-4000-8000-00000000c001";

describe("canned responses", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let svc: typeof import("./canned-responses");
  let ticketsSvc: typeof import("./tickets");
  let admin: Actor;
  let kim: Actor; // Service Desk (the default team)
  let nia: Actor; // IT › Network
  let hal: Actor; // HR
  let teamIds: { it: string; network: string; hr: string };

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-canned-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.SUPPORT_EMAIL = "help@acme-robotics.example";
    svc = await import("./canned-responses");
    ticketsSvc = await import("./tickets");
    db = (await import("@/lib/db/client")).getDb();

    const [a, k, n, h] = await db
      .insert(users)
      .values([
        { email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" },
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
        { email: "nia@acme-robotics.example", name: "Nia Network", role: "agent" },
        { email: "hal@acme-robotics.example", name: "Hal HR", role: "agent" },
      ])
      .returning();
    const [it] = await db.insert(teams).values({ name: "IT", position: 2 }).returning();
    const [network] = await db.insert(teams).values({ name: "Network", parentId: it.id, position: 0 }).returning();
    const [hr] = await db.insert(teams).values({ name: "HR", position: 5 }).returning();
    await db.insert(teamMembers).values([
      { teamId: DEFAULT_TEAM, userId: k.id },
      { teamId: network.id, userId: n.id },
      { teamId: hr.id, userId: h.id },
    ]);
    admin = userActor({ id: a.id, role: "admin" });
    kim = userActor({ id: k.id, role: "agent" });
    nia = userActor({ id: n.id, role: "agent" });
    hal = userActor({ id: h.id, role: "agent" });
    teamIds = { it: it.id, network: network.id, hr: hr.id };
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  const titles = async (actor: Actor) => (await svc.listForPicker(actor)).map((r) => r.title).sort();

  it("shows everyone's, your departments' (and the ones above them) and your own, nothing else", async () => {
    await svc.createCanned(admin, { title: "Welcome", bodyHtml: "<p>Hi there</p>", scope: "everyone" });
    await svc.createCanned(admin, { title: "IT: VPN", bodyHtml: "<p>Reset the VPN</p>", scope: "team", teamId: teamIds.it });
    await svc.createCanned(admin, { title: "HR: Leave", bodyHtml: "<p>Leave policy</p>", scope: "team", teamId: teamIds.hr });
    await svc.createCanned(kim, { title: "Kim's sign-off", bodyHtml: "<p>Cheers, Kim</p>" });

    // Network sits under IT, so Nia sees IT's responses; never HR's or Kim's own.
    expect(await titles(nia)).toEqual(["IT: VPN", "Welcome"]);
    expect(await titles(hal)).toEqual(["HR: Leave", "Welcome"]);
    expect(await titles(kim)).toEqual(["Kim's sign-off", "Welcome"]);
    // Admins see every shared one, but not someone's personal response.
    expect(await titles(admin)).toEqual(["HR: Leave", "IT: VPN", "Welcome"]);

    const own = (await svc.listForPicker(kim)).find((r) => r.title === "Kim's sign-off")!;
    expect(own).toMatchObject({ scope: "personal", mine: true, canEdit: true });
    await expect(svc.getCanned(nia, { id: own.id })).rejects.toBeInstanceOf(NotFound);
    await expect(svc.getCanned(admin, { id: own.id })).rejects.toBeInstanceOf(NotFound);
  });

  it("lets only admins make or change shared responses, and only owners their personal ones", async () => {
    await expect(svc.createCanned(kim, { title: "Mine for all", bodyHtml: "<p>x</p>", scope: "everyone" })).rejects.toBeInstanceOf(Forbidden);
    await expect(svc.createCanned(admin, { title: "No team", bodyHtml: "<p>x</p>", scope: "team" })).rejects.toBeInstanceOf(ValidationFailed);

    const shared = (await svc.listForPicker(kim)).find((r) => r.title === "Welcome")!;
    expect(shared.canEdit).toBe(false);
    await expect(svc.updateCanned(kim, { id: shared.id, title: "Hijacked" })).rejects.toBeInstanceOf(Forbidden);
    await expect(svc.archiveCanned(kim, { id: shared.id })).rejects.toBeInstanceOf(Forbidden);

    const own = await svc.createCanned(nia, { title: "Nia's note", bodyHtml: "<p>Checked the switch</p>", useFor: "note" });
    await expect(svc.updateCanned(kim, { id: own.id, title: "Not yours" })).rejects.toBeInstanceOf(NotFound);
    await expect(svc.updateCanned(admin, { id: own.id, title: "Not yours either" })).rejects.toBeInstanceOf(NotFound);
    const renamed = await svc.updateCanned(nia, { id: own.id, title: "Nia's switch note", shortcut: "switch" });
    expect(renamed).toMatchObject({ title: "Nia's switch note", shortcut: "switch", useFor: "note" });

    // The AI and API keys never use them.
    await expect(svc.listForPicker(aiActor())).rejects.toBeInstanceOf(Forbidden);
  });

  it("audits shared responses only, and keeps text but no pictures or scripts", async () => {
    const r = await svc.createCanned(admin, {
      title: "Clean",
      bodyHtml: '<p>Hello <img src="https://evil.example/x.png"><script>alert(1)</script><b>world</b></p>',
      scope: "everyone",
    });
    expect(r.bodyHtml).not.toMatch(/<img|<script/);
    expect(r.bodyHtml).toContain("<b>world</b>");
    expect(r.bodyText).toBe("Hello world");
    const events = await db.select().from(adminEvents).where(eq(adminEvents.entityId, r.id));
    expect(events.map((e) => e.type)).toEqual(["canned_response_created"]);

    const personal = await svc.createCanned(kim, { title: "Private", bodyHtml: "<p>secret</p>" });
    expect(await db.select().from(adminEvents).where(eq(adminEvents.entityId, personal.id))).toEqual([]);

    await expect(svc.createCanned(kim, { title: "Empty", bodyHtml: "<p> </p>" })).rejects.toBeInstanceOf(ValidationFailed);
    await expect(svc.createCanned(kim, { title: "Bad shortcut", bodyHtml: "<p>x</p>", shortcut: "no spaces!" })).rejects.toBeInstanceOf(ValidationFailed);
  });

  it("archives and restores; archived ones leave the picker and can't be edited", async () => {
    const r = await svc.createCanned(admin, { title: "Old policy", bodyHtml: "<p>old</p>", scope: "everyone" });
    await svc.archiveCanned(admin, { id: r.id });
    expect(await titles(kim)).not.toContain("Old policy");
    expect((await svc.listForSettings(admin, { includeArchived: true })).find((x) => x.id === r.id)?.archived).toBe(true);
    await expect(svc.updateCanned(admin, { id: r.id, title: "New" })).rejects.toBeInstanceOf(Conflict);
    await svc.restoreCanned(admin, { id: r.id });
    expect(await titles(kim)).toContain("Old policy");
  });

  it("stars and recent uses are each person's own", async () => {
    const welcome = (await svc.listForPicker(kim)).find((r) => r.title === "Welcome")!;
    await svc.setFavorite(kim, { id: welcome.id, favorite: true });
    await svc.recordUse(kim, { id: welcome.id });
    const kimView = (await svc.listForPicker(kim)).find((r) => r.id === welcome.id)!;
    const niaView = (await svc.listForPicker(nia)).find((r) => r.id === welcome.id)!;
    expect(kimView).toMatchObject({ favorite: true, useCount: 1 });
    expect(kimView.myLastUsedAt).not.toBeNull();
    expect(niaView).toMatchObject({ favorite: false, myLastUsedAt: null, useCount: 1 });
    await svc.setFavorite(kim, { id: welcome.id, favorite: false });
    expect((await svc.getCanned(kim, { id: welcome.id })).favorite).toBe(false);
  });

  it("lets an agent suggest a personal response, and an admin share a copy", async () => {
    const own = await svc.createCanned(kim, { title: "Great answer", bodyHtml: "<p>Try turning it off and on</p>", category: "Hardware" });
    await expect(svc.share(admin, { id: own.id, scope: "everyone" })).rejects.toBeInstanceOf(NotFound);
    await svc.suggest(kim, { id: own.id, suggested: true });

    // Admins see a suggestion in settings (read-only), never in their picker.
    const inSettings = (await svc.listForSettings(admin)).find((r) => r.id === own.id)!;
    expect(inSettings).toMatchObject({ suggested: true, ownerName: "Kim Agent", canEdit: false, mine: false });
    expect((await svc.listForPicker(admin)).some((r) => r.id === own.id)).toBe(false);
    await expect(svc.share(kim, { id: own.id, scope: "everyone" })).rejects.toBeInstanceOf(Forbidden);

    const copy = await svc.share(admin, { id: own.id, scope: "team", teamId: teamIds.network });
    expect(copy).toMatchObject({ title: "Great answer", scope: "team", teamLabel: "IT › Network", category: "Hardware" });
    expect(await titles(nia)).toContain("Great answer");
    // Kim keeps the personal one; the suggestion is done.
    const [original] = await db.select().from(cannedResponses).where(eq(cannedResponses.id, own.id));
    expect(original).toMatchObject({ scope: "personal", suggestedAt: null });
  });

  it("fills placeholders from a ticket the agent can see, escaped, with fallbacks", async () => {
    const r = await svc.createCanned(admin, {
      title: "Greeting",
      bodyHtml: '<p>Hi {{requester.first_name | "there"}}, about #{{ticket.number}} ({{ticket.subject}}).</p><p>{{cursor}}</p><p>{{agent.first_name}} at {{helpdesk.name}}{{custom.nope}}</p>',
      scope: "everyone",
    });
    const { number } = await ticketsSvc.create(kim, {
      subject: "<b>Printer</b> & jam",
      bodyText: "It broke.",
      requesterEmail: "ann@acme-robotics.example",
      requesterName: "Ann Lee",
    });
    const out = await svc.render(kim, { id: r.id, number });
    expect(out.html).toContain(`Hi Ann, about #${number} (&lt;b&gt;Printer&lt;/b&gt; &amp; jam).`);
    expect(out.html).toContain("{{cursor}}");
    expect(out.html).toContain("Kim at");
    expect(out.missing).toEqual(["custom.nope"]);

    // No name: the fallback is used, and it isn't reported as missing.
    const { number: noName } = await ticketsSvc.create(kim, { subject: "VPN", bodyText: "Down.", requesterEmail: "x@acme-robotics.example" });
    await db.update(users).set({ name: "" }).where(eq(users.email, "x@acme-robotics.example"));
    expect((await svc.render(kim, { id: r.id, number: noName })).html).toContain("Hi there,");

    // A ticket Hal can't see is "not found", like a missing number.
    await expect(svc.render(hal, { id: r.id, number })).rejects.toBeInstanceOf(NotFound);
    await expect(svc.render(kim, { id: r.id, number: 999_999 })).rejects.toBeInstanceOf(NotFound);
  });
});
