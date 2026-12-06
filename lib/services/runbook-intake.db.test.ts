// The HR intake form against a real Postgres: links (shown once, stored
// hashed, revocable), the public form (requested runbook only, untrusted
// text cleaned, honeypot, rate limits) and the HR contact's receipt.

import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { adminEvents, rateLimits, runbookIntakeLinks, runbooks, runbookStakeholders, tickets, users } from "@/lib/db/schema";
import { Forbidden, ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const STANDARD_ONBOARDING = "00000000-0000-4000-8000-00000000d001";
const STANDARD_OFFBOARDING = "00000000-0000-4000-8000-00000000d002";

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

describe("HR intake form", { timeout: 120_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let svc: typeof import("./runbook-intake");
  let ada: Actor;
  let kim: Actor;
  let outbox: string;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    outbox = await mkdtemp(path.join(os.tmpdir(), "unseat-intake-"));
    process.env.EMAIL_DRIVER = "capture";
    process.env.EMAIL_OUTBOX_DIR = outbox;
    svc = await import("./runbook-intake");
    db = (await import("@/lib/db/client")).getDb();
    const [a, k] = await db
      .insert(users)
      .values([
        { email: "ada@acme-robotics.example", name: "Ada Admin", role: "admin" },
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
      ])
      .returning();
    ada = userActor({ id: a.id, role: "admin" });
    kim = userActor({ id: k.id, role: "agent" });
  }, 120_000);

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
    await rm(outbox, { recursive: true, force: true });
  }, 60_000);

  const mail = async () =>
    Promise.all((await readdir(outbox)).filter((f) => f.endsWith(".json")).sort().map(async (f) => JSON.parse(await readFile(path.join(outbox, f), "utf8"))));

  const onboarding = (extra: Record<string, unknown> = {}) => ({
    kind: "onboarding",
    name: "Ari New",
    title: "Robot technician",
    department: "Assembly",
    managerName: "Sam Lead",
    managerEmail: "sam@acme-robotics.example",
    location: "Remote",
    employmentType: "Employee",
    date: inDays(14),
    personalEmail: "ari@example.com",
    equipment: "Laptop, headset",
    notes: "Needs the CAD licence.",
    hrName: "Pat People",
    hrEmail: "pat@acme-robotics.example",
    website: "",
    ...extra,
  });

  let token = "";
  let linkId = "";

  it("lets only admins make links, shows the token once and stores only its hash", async () => {
    await expect(svc.createIntakeLink(kim, { name: "Sneaky", kinds: ["onboarding"] })).rejects.toBeInstanceOf(Forbidden);
    const made = await svc.createIntakeLink(ada, {
      name: "Acme Robotics HR",
      kinds: ["onboarding", "offboarding"],
      defaultTemplateIds: { onboarding: STANDARD_ONBOARDING, offboarding: STANDARD_OFFBOARDING },
    });
    token = made.token;
    linkId = made.link.id;
    expect(token).toMatch(/^ui_[A-Za-z0-9_-]{32}$/);
    expect(made.path).toBe(`/intake/${token}`);
    expect(made.link).toMatchObject({ name: "Acme Robotics HR", revoked: false, lastUsedAt: null, createdByName: "Ada Admin" });
    const [row] = await db.select().from(runbookIntakeLinks).where(eq(runbookIntakeLinks.id, linkId));
    expect(row.tokenHash).not.toContain(token);
    expect(JSON.stringify(await db.select().from(adminEvents).where(eq(adminEvents.entityId, linkId)))).not.toContain(token);
    expect((await svc.listIntakeLinks(ada)).map((l) => l.id)).toContain(linkId);
  });

  it("refuses a suggested template of the wrong kind", async () => {
    await expect(
      svc.createIntakeLink(ada, { name: "Mixed up", kinds: ["onboarding"], defaultTemplateIds: { onboarding: STANDARD_OFFBOARDING } }),
    ).rejects.toBeInstanceOf(ValidationFailed);
  });

  it("opens a working link and shows only the help desk's name and the kinds", async () => {
    const opened = await svc.openIntakeLink(token, "203.0.113.1");
    expect(opened.status).toBe("ok");
    if (opened.status === "ok") expect(Object.keys(opened.form).sort()).toEqual(["helpdeskName", "kinds"]);
    expect(await svc.openIntakeLink("ui_" + "x".repeat(32), "203.0.113.1")).toEqual({ status: "not_found" });
    expect(await svc.openIntakeLink("not-a-token", null)).toEqual({ status: "not_found" });
  });

  it("turns a submission into a requested runbook only, with cleaned text, and emails a receipt", async () => {
    const before = (await mail()).length;
    const result = await svc.submitIntake(token, "203.0.113.1", onboarding({ name: "  Ari\u0000 ‮New  ", notes: "Line one\r\n\r\n\r\n\r\nLine two\u0007" }));
    expect(result).toEqual({ status: "ok", receiptSent: true });

    const [rb] = await db.select().from(runbooks).where(eq(runbooks.intakeLinkId, linkId));
    expect(rb).toMatchObject({ state: "requested", kind: "onboarding", anchorDate: inDays(14), templateId: STANDARD_ONBOARDING, cutoffAt: null });
    expect(rb.subject).toMatchObject({ name: "Ari New", notes: "Line one\n\nLine two", personalEmail: "ari@example.com" });
    const [ticket] = await db.select().from(tickets).where(eq(tickets.id, rb.ticketId));
    expect(ticket.createdVia).toBe("intake_form");
    // No task tickets: nothing starts until an agent reviews it.
    expect(await db.select().from(tickets).where(and(eq(tickets.runbookId, rb.id), like(tickets.taskKey, "%")))).toHaveLength(0);
    const roles = (await db.select().from(runbookStakeholders).where(eq(runbookStakeholders.runbookId, rb.id))).map((s) => s.role).sort();
    expect(roles).toContain("hr");
    const [link] = await db.select().from(runbookIntakeLinks).where(eq(runbookIntakeLinks.id, linkId));
    expect(link.lastUsedAt).not.toBeNull();

    const sent = (await mail()).slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0].to[0].address).toBe("pat@acme-robotics.example");
    expect(sent[0].subject).toContain(`[#${ticket.number}]`);
    expect(sent[0].autoSubmitted).toBe("auto-generated");
    // The receipt never echoes the free-text notes.
    expect(sent[0].text).not.toContain("Line two");
  });

  it("resolves an offboarding's cut-off time to an instant and requires it", async () => {
    expect(await svc.submitIntake(token, "203.0.113.2", onboarding({ kind: "offboarding", name: "Bo Leaving", date: inDays(7) }))).toMatchObject({
      status: "invalid",
      issues: { cutoffTime: expect.any(String) },
    });
    expect(await svc.submitIntake(token, "203.0.113.2", onboarding({ kind: "offboarding", name: "Bo Leaving", date: inDays(7), cutoffTime: "16:30" }))).toMatchObject({ status: "ok" });
    const rows = await db.select().from(runbooks).where(eq(runbooks.kind, "offboarding"));
    expect(rows).toHaveLength(1);
    expect(rows[0].cutoffAt).toBeInstanceOf(Date);
    // A leaver's personal address isn't kept.
    expect(rows[0].subject.personalEmail).toBeUndefined();
  });

  it("refuses bad input with field messages, and our own address as the HR contact", async () => {
    const bad = await svc.submitIntake(token, "203.0.113.3", onboarding({ name: "   ", hrEmail: "not an email", date: "2026-02-30", managerEmail: "nope" }));
    expect(bad.status).toBe("invalid");
    if (bad.status === "invalid") expect(Object.keys(bad.issues).sort()).toEqual(["date", "hrEmail", "managerEmail", "name"]);
    expect(await svc.submitIntake(token, "203.0.113.3", onboarding({ date: inDays(900) }))).toMatchObject({ status: "invalid", issues: { date: expect.any(String) } });
    expect(await svc.submitIntake(token, "203.0.113.3", onboarding({ hrEmail: "support@localhost" }))).toMatchObject({ status: "invalid", issues: { hrEmail: expect.any(String) } });
  });

  it("says thanks to a bot that fills the honeypot, and creates nothing", async () => {
    const count = (await db.select().from(runbooks)).length;
    expect(await svc.submitIntake(token, "203.0.113.4", onboarding({ website: "https://spam.example" }))).toEqual({ status: "ok", receiptSent: false });
    expect(await db.select().from(runbooks)).toHaveLength(count);
  });

  it("caps submissions per address, and receipts per HR address", async () => {
    await db.delete(rateLimits);
    const results = [];
    for (let i = 0; i < svc.INTAKE_LIMITS.submitsPerAddress.limit + 1; i++) {
      results.push(await svc.submitIntake(token, "198.51.100.9", onboarding({ name: `Person ${i}` })));
    }
    expect(results.at(-1)).toEqual({ status: "rate_limited" });
    const receipts = results.filter((r) => r.status === "ok" && r.receiptSent).length;
    expect(receipts).toBe(svc.INTAKE_LIMITS.receiptsPerAddress.limit);
  });

  it("caps failed lookups per address", async () => {
    await db.delete(rateLimits);
    const wrong = "ui_" + "y".repeat(32);
    for (let i = 0; i < svc.INTAKE_LIMITS.failedPerAddress.limit; i++) expect((await svc.openIntakeLink(wrong, "192.0.2.7")).status).toBe("not_found");
    expect(await svc.openIntakeLink(wrong, "192.0.2.7")).toEqual({ status: "rate_limited" });
    // Another address, and the real link, carry on.
    expect((await svc.openIntakeLink(wrong, "192.0.2.8")).status).toBe("not_found");
    expect((await svc.openIntakeLink(token, "192.0.2.7")).status).toBe("ok");
  });

  it("stops working once revoked, and logs it", async () => {
    await svc.revokeIntakeLink(ada, { id: linkId });
    expect(await svc.openIntakeLink(token, "203.0.113.5")).toEqual({ status: "not_found" });
    expect(await svc.submitIntake(token, "203.0.113.5", onboarding())).toEqual({ status: "not_found" });
    const types = (await db.select().from(adminEvents).where(eq(adminEvents.entityId, linkId))).map((e) => e.type);
    expect(types).toEqual(["runbook_intake_link_created", "runbook_intake_link_revoked"]);
  });
});
