// Hand-made ticket links against a real Postgres (v1.3 spec 4.2 and 10):
// related and duplicate_of links, events on both tickets (Rule 6), system
// links that only their own operation may remove, and tickets the actor
// can't see shown without their details.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiActor, userActor, workflowActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { teamMembers, teams, ticketEvents, ticketLinks, tickets, users } from "@/lib/db/schema";
import { Conflict, Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const DEFAULT_TEAM = "00000000-0000-4000-8000-00000000c001";

describe("ticket links", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let links: typeof import("./ticket-links");
  let ticketsSvc: typeof import("./tickets");
  let kim: Actor;
  let hal: Actor;
  let hrTeamId: string;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-links-"));
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = path.join(dataDir, "outbox");
    process.env.SUPPORT_EMAIL = "help@acme-robotics.example";
    links = await import("./ticket-links");
    ticketsSvc = await import("./tickets");
    db = (await import("@/lib/db/client")).getDb();

    const [k, h] = await db
      .insert(users)
      .values([
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
        { email: "hal@acme-robotics.example", name: "Hal HR", role: "agent" },
      ])
      .returning();
    const [hr] = await db.insert(teams).values({ name: "HR", position: 5 }).returning();
    hrTeamId = hr.id;
    await db.insert(teamMembers).values([
      { teamId: DEFAULT_TEAM, userId: k.id },
      { teamId: hr.id, userId: h.id },
    ]);
    kim = userActor({ id: k.id, role: "agent" });
    hal = userActor({ id: h.id, role: "agent" });
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
  });

  async function newTicket(subject: string) {
    const t = await ticketsSvc.create(kim, { subject, bodyText: "Details.", requesterEmail: "ann@acme-robotics.example" });
    const [row] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, t.number));
    return { id: row.id, number: t.number };
  }

  async function linkEvents(ticketId: string) {
    return db
      .select()
      .from(ticketEvents)
      .where(and(eq(ticketEvents.ticketId, ticketId), eq(ticketEvents.type, "link_added")))
      .orderBy(ticketEvents.createdAt);
  }

  it("links two tickets as duplicate_of, with an event on each and a label for each end", async () => {
    const a = await newTicket("Outlook asks for password");
    const b = await newTicket("Password prompt in Outlook");
    const { id } = await links.addLink(kim, { number: b.number, otherNumber: a.number, type: "duplicate_of" });

    expect(await links.listLinks(kim, { number: b.number })).toEqual([
      expect.objectContaining({
        id,
        type: "duplicate_of",
        direction: "outgoing",
        label: "Duplicate of",
        other: { number: a.number, subject: "Outlook asks for password", status: "new", merged: false },
        removable: true,
      }),
    ]);
    expect(await links.listLinks(kim, { number: a.number })).toEqual([expect.objectContaining({ direction: "incoming", label: "Has duplicates" })]);
    expect((await linkEvents(b.id))[0].meta).toMatchObject({ linkId: id, type: "duplicate_of", direction: "outgoing", otherNumber: a.number });
    expect((await linkEvents(a.id))[0].meta).toMatchObject({ linkId: id, direction: "incoming", otherNumber: b.number });

    // Each the duplicate of the other makes no sense.
    await expect(links.addLink(kim, { number: a.number, otherNumber: b.number, type: "duplicate_of" })).rejects.toBeInstanceOf(Conflict);
    await expect(links.addLink(kim, { number: b.number, otherNumber: a.number, type: "duplicate_of" })).rejects.toBeInstanceOf(Conflict);
  });

  it("stores related once and refuses it the other way round", async () => {
    const a = await newTicket("Wi-Fi drops on floor 3");
    const b = await newTicket("Wi-Fi slow on floor 3");
    await links.addLink(kim, { number: a.number, otherNumber: b.number, type: "related" });
    await expect(links.addLink(kim, { number: b.number, otherNumber: a.number, type: "related" })).rejects.toBeInstanceOf(Conflict);
    expect((await links.listLinks(kim, { number: b.number })).map((l) => l.label)).toEqual(["Related"]);
    await expect(links.addLink(kim, { number: a.number, otherNumber: a.number, type: "related" })).rejects.toBeInstanceOf(ValidationFailed);
  });

  it("removes a hand-made link (link_removed on both) but never a system link", async () => {
    const a = await newTicket("Printer jam");
    const b = await newTicket("Printer jam again");
    const { id } = await links.addLink(kim, { number: a.number, otherNumber: b.number, type: "related" });
    expect(await links.removeLink(kim, { number: b.number, linkId: id })).toEqual({ removed: true });
    expect(await links.listLinks(kim, { number: a.number })).toEqual([]);
    const removed = await db.select().from(ticketEvents).where(eq(ticketEvents.type, "link_removed"));
    expect(removed.filter((e) => e.meta.linkId === id).map((e) => e.ticketId).sort()).toEqual([a.id, b.id].sort());
    // Can be added again after removal.
    await links.addLink(kim, { number: a.number, otherNumber: b.number, type: "related" });

    // A split link: only split itself creates it, and it stays.
    const c = await newTicket("VPN fails (split)");
    const [split] = await db.insert(ticketLinks).values({ sourceId: c.id, targetId: a.id, type: "split_from", createdByType: "user", createdBy: "x" }).returning();
    const [listed] = (await links.listLinks(kim, { number: c.number })).filter((l) => l.id === split.id);
    expect(listed).toMatchObject({ label: "Split from", removable: false });
    await expect(links.removeLink(kim, { number: c.number, linkId: split.id })).rejects.toBeInstanceOf(ValidationFailed);
  });

  it("shows a linked ticket the actor can't see without its number or subject", async () => {
    const mine = await newTicket("Laptop for new starter");
    const hidden = await newTicket("Salary letter");
    await db.update(tickets).set({ teamId: hrTeamId }).where(eq(tickets.id, hidden.id));
    // An admin-style link made by the system; Kim can't link to what she can't see.
    await db.insert(ticketLinks).values({ sourceId: mine.id, targetId: hidden.id, type: "related", createdByType: "system" });
    await expect(links.addLink(kim, { number: mine.number, otherNumber: hidden.number, type: "duplicate_of" })).rejects.toBeInstanceOf(NotFound);

    const [link] = await links.listLinks(kim, { number: mine.number });
    expect(link).toMatchObject({ type: "related", other: null, removable: false });
    await expect(links.removeLink(kim, { number: mine.number, linkId: link.id })).rejects.toBeInstanceOf(NotFound);
    await expect(links.listLinks(hal, { number: mine.number })).rejects.toBeInstanceOf(NotFound);
  });

  it("marks merged tickets and refuses new links to or from them", async () => {
    const primary = await newTicket("Dock not charging");
    const secondary = await newTicket("Dock dead");
    await db.insert(ticketLinks).values({ sourceId: secondary.id, targetId: primary.id, type: "merged_into", createdByType: "user", createdBy: "x" });
    await db.update(tickets).set({ status: "closed", mergedIntoId: primary.id, mergedAt: new Date() }).where(eq(tickets.id, secondary.id));

    const [onPrimary] = await links.listLinks(kim, { number: primary.number });
    expect(onPrimary).toMatchObject({ label: "Merged into this", other: { number: secondary.number, status: "closed", merged: true }, removable: false });

    const other = await newTicket("Monitor flicker");
    await expect(links.addLink(kim, { number: other.number, otherNumber: secondary.number, type: "related" })).rejects.toThrow(
      `was merged into #${primary.number}`,
    );
    await expect(links.addLink(kim, { number: secondary.number, otherNumber: other.number, type: "related" })).rejects.toBeInstanceOf(Conflict);
  });

  it("keeps the AI and workflows from linking (Rule 8)", async () => {
    const a = await newTicket("Teams crash");
    const b = await newTicket("Teams crash 2");
    await expect(links.addLink(aiActor(), { number: a.number, otherNumber: b.number, type: "related" })).rejects.toBeInstanceOf(Forbidden);
    await expect(links.addLink(workflowActor("wf-1"), { number: a.number, otherNumber: b.number, type: "related" })).rejects.toBeInstanceOf(Forbidden);
  });
});
