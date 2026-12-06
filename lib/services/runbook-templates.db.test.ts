// The runbook templates service against a real Postgres: the three starter
// templates, versioning on save, the guards, archive and restore, the audit
// log, and who may do what.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiActor, userActor, type Actor } from "@/lib/auth/actor";
import { closeDb, type Db } from "@/lib/db/client";
import { adminEvents, runbookTemplateTasks, teams, users } from "@/lib/db/schema";
import { Conflict, Forbidden, ValidationFailed } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);
const DESK = "00000000-0000-4000-8000-00000000c001";
const STANDARD_ONBOARDING = "00000000-0000-4000-8000-00000000d001";
const URGENT_OFFBOARDING = "00000000-0000-4000-8000-00000000d003";

describe("runbook templates service", { timeout: 120_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let svc: typeof import("./runbook-templates");
  let ada: Actor;
  let kim: Actor;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    svc = await import("./runbook-templates");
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
  }, 60_000);

  const step = (key: string, extra: Partial<import("./runbook-templates").TemplateTaskInput> = {}) => ({
    key,
    title: `Do ${key}`,
    ownerKind: "department" as const,
    ownerTeamId: DESK,
    offsetDays: -2,
    ...extra,
  });

  it("starts with the three starter templates, valid and readable by agents", async () => {
    const list = await svc.listTemplates(kim);
    expect(list.map((t) => [t.name, t.kind, t.confidentialDefault])).toEqual([
      ["Standard onboarding", "onboarding", false],
      ["Standard offboarding", "offboarding", false],
      ["Urgent offboarding", "offboarding", true],
    ]);
    for (const summary of list) {
      expect(summary.taskCount).toBeGreaterThan(0);
      const full = await svc.getTemplate(kim, { id: summary.id });
      // The seed itself passes every rule the editor enforces.
      expect(svc.taskListIssues(full.tasks)).toEqual({});
      for (const task of full.tasks) {
        if (task.ownerKind === "department") expect(task.ownerTeamId).toBe(DESK);
        if (task.ownerKind === "stakeholder") expect(task.ownerStakeholderRole).not.toBeNull();
      }
    }
    // Offboarding carries the account deletion step, 22 business days (about 30 calendar days) after the last day.
    const offboarding = await svc.getTemplate(kim, { id: "00000000-0000-4000-8000-00000000d002" });
    expect(offboarding.tasks.some((t) => /delete/i.test(t.title) && t.offsetDays === 22)).toBe(true);
  });

  it("lets only admins change templates", async () => {
    await expect(svc.createTemplate(kim, { kind: "onboarding", name: "Sneaky", tasks: [step("a")] })).rejects.toBeInstanceOf(Forbidden);
    await expect(svc.archiveTemplate(kim, { id: STANDARD_ONBOARDING })).rejects.toBeInstanceOf(Forbidden);
    await expect(svc.listTemplates(aiActor())).rejects.toBeInstanceOf(Forbidden);
  });

  it("creates a template at version 1 and logs it", async () => {
    const t = await svc.createTemplate(ada, {
      kind: "onboarding",
      name: "Contractor onboarding",
      tasks: [step("account"), step("laptop", { dependsOn: ["account"], day1Blocking: true, dueTime: "09:30" }), step("welcome", { ownerKind: "stakeholder", ownerTeamId: null, ownerStakeholderRole: "manager", offsetDays: 0 })],
    });
    expect(t).toMatchObject({ version: 1, taskCount: 3, archived: false });
    expect(t.tasks.map((x) => [x.key, x.dependsOn, x.dueTime])).toEqual([
      ["account", [], null],
      ["laptop", ["account"], "09:30"],
      ["welcome", [], null],
    ]);
    const [event] = await db.select().from(adminEvents).where(and(eq(adminEvents.entity, "runbook_template"), eq(adminEvents.entityId, t.id)));
    expect(event.type).toBe("runbook_template_created");
  });

  it("saves new steps as the next version and keeps the old version's rows", async () => {
    const [t] = (await svc.listTemplates(ada)).filter((x) => x.name === "Contractor onboarding");
    const before = await svc.getTemplate(ada, { id: t.id });
    // The same steps again: no new version.
    const same = await svc.updateTemplate(ada, { id: t.id, tasks: before.tasks });
    expect(same.version).toBe(1);
    // A changed offset: version 2, and version 1 still readable.
    const changed = await svc.updateTemplate(ada, { id: t.id, tasks: before.tasks.map((x) => (x.key === "account" ? { ...x, offsetDays: -5 } : x)) });
    expect(changed.version).toBe(2);
    expect(changed.tasks.find((x) => x.key === "account")!.offsetDays).toBe(-5);
    expect((await svc.getTemplate(ada, { id: t.id, version: 1 })).tasks.find((x) => x.key === "account")!.offsetDays).toBe(-2);
    expect(changed.versions.map((v) => v.version)).toEqual([2, 1]);
    expect(await db.select().from(runbookTemplateTasks).where(eq(runbookTemplateTasks.templateId, t.id))).toHaveLength(6);
    // A rename alone keeps the version.
    expect((await svc.updateTemplate(ada, { id: t.id, name: "Contractor start" })).version).toBe(2);
  });

  it("refuses bad step lists: repeated keys, unknown or looping dependencies, owners that don't fit, bad conditions, no steps", async () => {
    const issuesOf = async (tasks: unknown[]) => {
      try {
        await svc.createTemplate(ada, { kind: "onboarding", name: "Bad", tasks: tasks as never });
      } catch (err) {
        if (err instanceof ValidationFailed) return err.issues;
        throw err;
      }
      return {};
    };
    expect(await issuesOf([step("a"), step("a")])).toHaveProperty(["tasks.1.key"]);
    expect(await issuesOf([step("a", { dependsOn: ["zzz"] })])).toHaveProperty(["tasks.0.dependsOn"]);
    expect(Object.values(await issuesOf([step("a", { dependsOn: ["b"] }), step("b", { dependsOn: ["a"] })]))[0]).toMatch(/loop/);
    expect(await issuesOf([step("a", { ownerKind: "agent" })])).toHaveProperty(["tasks.0.owner"]);
    expect(await issuesOf([step("a", { ownerKind: "stakeholder", ownerTeamId: null })])).toHaveProperty(["tasks.0.owner"]);
    const [old] = await db.insert(teams).values({ name: "Old desk", archivedAt: new Date() }).returning();
    expect(await issuesOf([step("a", { ownerTeamId: old.id })])).toHaveProperty(["tasks.0.owner"]);
    expect(await issuesOf([step("a", { ownerKind: "agent", ownerTeamId: null, ownerUserId: "00000000-0000-4000-8000-0000000000aa" })])).toHaveProperty(["tasks.0.owner"]);
    expect(await issuesOf([step("a", { conditions: { all: [{ field: "subject", op: "eq", value: "x" }] } })])).toHaveProperty(["tasks.0.conditions.all.0"]);
    expect(await issuesOf([step("a", { conditions: { all: [{ field: "runbook.location", op: "eq", value: "Remote" }] } })])).toEqual({});
    expect(await issuesOf([step("Bad Key")])).toHaveProperty(["tasks.0.key"]);
    await expect(svc.createTemplate(ada, { kind: "onboarding", name: "Empty", tasks: [] })).rejects.toBeInstanceOf(ValidationFailed);
  });

  it("archives and restores, refuses edits while archived, and logs both", async () => {
    await svc.archiveTemplate(ada, { id: URGENT_OFFBOARDING });
    expect((await svc.listTemplates(kim)).map((t) => t.id)).not.toContain(URGENT_OFFBOARDING);
    expect((await svc.listTemplates(ada, { includeArchived: true })).map((t) => t.id)).toContain(URGENT_OFFBOARDING);
    await expect(svc.updateTemplate(ada, { id: URGENT_OFFBOARDING, name: "Renamed" })).rejects.toBeInstanceOf(Conflict);
    await svc.restoreTemplate(ada, { id: URGENT_OFFBOARDING });
    expect((await svc.getTemplate(ada, { id: URGENT_OFFBOARDING })).archived).toBe(false);
    const types = (await db.select().from(adminEvents).where(and(eq(adminEvents.entity, "runbook_template"), eq(adminEvents.entityId, URGENT_OFFBOARDING)))).map((e) => e.type);
    expect(types).toEqual(["runbook_template_archived", "runbook_template_restored"]);
  });
});
