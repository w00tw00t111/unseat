// The SQL conditions (conditions-sql.ts) must pick exactly the tickets the
// JS evaluator (conditions.ts) picks. This runs both over the same tickets in
// a real Postgres: every field, every operator, many values, odd stored data
// (blank, mixed case, wrong types, malformed dates), every SLA state, three
// viewers for "$me" and "$myTeams", departments with sub-departments
// (roll-up), and random nested groups. Any difference fails with the
// condition, the viewer and the ticket's value.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, type Db } from "@/lib/db/client";
import { fieldDefinitions, runbooks, teams, ticketLinks, tickets, users } from "@/lib/db/schema";
import { AI_STATES, CHANNELS, RESOLVED_BY, TICKET_ORIGINS, TICKET_PRIORITIES, TICKET_STATUSES } from "@/lib/db/schema/enums";
import { createTempDatabase } from "@/test/temp-database";
import {
  ConditionsSchema,
  evaluateConditions,
  OPS_BY_TYPE,
  type Condition,
  type ConditionNode,
  type Conditions,
  type FieldCatalog,
  type FieldInfo,
  type TicketFacts,
} from "./conditions";
import { compileConditions } from "./conditions-sql";

const run = promisify(execFile);

const NOW = new Date("2026-12-05T12:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(NOW.getTime() + ms);

/** A small seeded random generator, so a failure can be run again exactly. */
function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)];
  return { next, pick };
}

const MISSING = Symbol("missing");

// Stored custom values, sensible and not: what old data, imports or a
// changed field might leave behind.
const CUSTOM_VALUES: Record<string, unknown[]> = {
  device_type: ["laptop", "Laptop ", "phone", "desktop", "", "  ", null, MISSING, 5, "tablet", true, ["laptop"]],
  apps: [["vpn"], ["VPN", "email"], [], ["  "], "vpn", null, MISSING, ["email", "vpn"], ["crm", null], [1, "vpn"], { a: 1 }],
  seats: [12, "12", " 7 ", "abc", 0, -3.5, null, MISSING, true, "1e3", 1.5, ".5", "5.", "", "1e400", 1000],
  renewal: [
    "2027-01-15",
    "2026-12-05",
    "2026-11-01",
    "2026-02-30",
    "2024-02-29",
    "not a date",
    "2026-12-05T10:00:00Z",
    "2026-12-05T23:30:00-02:00",
    " 2026-11-01 ",
    null,
    MISSING,
    1796464800000,
    "",
    "2026-12-05T10:00:00.123456Z",
    "0000-01-01",
    "2026-12-05T24:00:00Z",
    "2026-12-05T10:00:00+15:00",
    "2026-12-05T10:00",
    true,
  ],
  vip: [true, false, "true", "false", null, MISSING, "yes", 1],
  owner: ["KIM", "LEO", null, MISSING, "", "KIM_UPPER"],
  notes: ["Call back after 5", "  ", null, MISSING, 42, ["a", "b"], { x: 1 }, "CALL back", true, "Robot arm, again"],
  old_field: ["legacy", null, MISSING, "LEGACY "],
};

describe("conditions: SQL and JS agree", { timeout: 300_000 }, () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let fullCatalog: FieldCatalog;
  let viewCatalog: FieldCatalog;
  let facts: Map<string, TicketFacts>;
  let KIM: string;
  let LEO: string;
  /** Departments: IT > Infra > Network, HR > Old (archived), and the default desk. */
  const T: Record<"desk" | "it" | "infra" | "network" | "hr" | "old", string> = { desk: "00000000-0000-4000-8000-00000000c001" } as never;
  /** Each viewer's own departments, for "$myTeams". */
  const myTeamsOf = (me: string | null): string[] => (me === KIM ? [T.it] : me === LEO ? [T.network, T.hr] : []);

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    db = (await import("@/lib/db/client")).getDb();

    const [kim, leo, pat, sam] = await db
      .insert(users)
      .values([
        { email: "kim@acme-robotics.example", name: "Kim Agent", role: "agent" },
        { email: "leo@acme-robotics.example", name: "Leo Agent", role: "agent" },
        { email: "pat@example.com", name: "Pat Customer", role: "requester" },
        { email: "SAM@Example.com", name: "  Sam  ", role: "requester" },
      ])
      .returning();
    KIM = kim.id;
    LEO = leo.id;

    const [it] = await db.insert(teams).values({ name: "IT" }).returning();
    const [infra] = await db.insert(teams).values({ name: "Infrastructure", parentId: it.id }).returning();
    const [network] = await db.insert(teams).values({ name: "Network", parentId: infra.id }).returning();
    const [hr] = await db.insert(teams).values({ name: "HR" }).returning();
    const [old] = await db.insert(teams).values({ name: "Old", parentId: hr.id, archivedAt: NOW }).returning();
    Object.assign(T, { it: it.id, infra: infra.id, network: network.id, hr: hr.id, old: old.id });

    const options = (...values: string[]) => values.map((value) => ({ value, label: value }));
    await db.insert(fieldDefinitions).values([
      { key: "device_type", label: "Device type", type: "dropdown", options: options("laptop", "phone", "desktop") },
      { key: "apps", label: "Affected apps", type: "multiselect", options: options("vpn", "email", "crm") },
      { key: "seats", label: "Seats", type: "number" },
      { key: "renewal", label: "Renewal date", type: "date" },
      { key: "vip", label: "VIP", type: "checkbox" },
      { key: "owner", label: "Owner", type: "agent" },
      { key: "notes", label: "Notes", type: "text" },
      { key: "old_field", label: "Old field", type: "text", archivedAt: NOW },
    ]);

    const r = random(20261205);
    const resolve = (key: string, value: unknown) => {
      if (key !== "owner") return value;
      return value === "KIM" ? KIM : value === "LEO" ? LEO : value === "KIM_UPPER" ? KIM.toUpperCase() : value;
    };
    // Due and warning points around NOW, for both SLA clocks.
    const slaShapes: [number | null, number | null][] = [
      [null, null],
      [60 * MINUTE, 30 * MINUTE],
      [60 * MINUTE, -MINUTE],
      [-5 * MINUTE, -30 * MINUTE],
      [0, -10 * MINUTE],
      [2 * DAY, DAY],
      [-DAY, -2 * DAY],
    ];
    const rows = Array.from({ length: 90 }, (_, i) => {
      const created = at(-Math.floor(r.next() * 60 * DAY));
      const custom: Record<string, unknown> = {};
      for (const [key, values] of Object.entries(CUSTOM_VALUES)) {
        // The first tickets take each value in turn, so every one is used; the rest are random.
        const value = i < values.length ? values[i] : r.pick(values);
        if (value !== MISSING) custom[key] = resolve(key, value);
      }
      const [firstDue, firstWarn] = r.pick(slaShapes);
      const [resDue, resWarn] = r.pick(slaShapes);
      const status = r.pick(TICKET_STATUSES);
      const resolved = status === "resolved" || status === "closed";
      return {
        subject: r.pick(["VPN keeps dropping", "  printer JAM  ", "Laptop won't boot", "vpn", "Robot arm stuck"]),
        status,
        priority: r.pick(TICKET_PRIORITIES),
        category: r.pick(["Network", " network ", null, "", "Hardware"]),
        tags: r.pick([[], ["remote", "VPN"], ["vpn"], [" ", "Printer"], ["urgent", "remote"]]),
        requesterId: r.pick([pat.id, sam.id]),
        assigneeId: r.pick([null, KIM, LEO]),
        teamId: r.pick([null, T.desk, T.it, T.infra, T.network, T.hr, T.old]),
        channel: r.pick(CHANNELS),
        summary: r.pick([null, "", "User cannot connect to VPN"]),
        aiState: r.pick(AI_STATES),
        resolvedBy: r.pick([null, ...RESOLVED_BY]),
        createdAt: created,
        updatedAt: new Date(created.getTime() + Math.floor(r.next() * 5 * DAY)),
        firstResponseAt: r.next() < 0.5 ? null : at(-Math.floor(r.next() * 3 * DAY)),
        resolvedAt: resolved && r.next() < 0.8 ? at(-Math.floor(r.next() * 2 * DAY)) : null,
        firstResponseBreached: r.next() < 0.15,
        resolutionBreached: r.next() < 0.15,
        firstResponseDueAt: firstDue === null ? null : at(firstDue),
        firstResponseWarnAt: firstWarn === null ? null : at(firstWarn),
        resolutionDueAt: resDue === null ? null : at(resDue),
        resolutionWarnAt: resWarn === null ? null : at(resWarn),
        slaPausedAt: r.next() < 0.15 ? at(-HOUR) : null,
        createdVia: r.pick(TICKET_ORIGINS),
        confidential: r.next() < 0.3,
        dueAt: r.next() < 0.5 ? null : at(Math.floor((r.next() - 0.5) * 20 * DAY)),
        custom,
      };
    });
    // Boundaries for "$daysAgo": exactly 30 days old, and a millisecond either side.
    rows[0].createdAt = at(-30 * DAY);
    rows[1].createdAt = at(-30 * DAY - 1);
    rows[2].createdAt = at(-30 * DAY + 1);
    const inserted = await db.insert(tickets).values(rows).returning({ id: tickets.id });
    // Two runbooks (an active onboarding, a requested offboarding); other
    // tickets join them as tasks, a few as plain members with no task key.
    const [onboarding, offboarding] = await db
      .insert(runbooks)
      .values([
        { ticketId: inserted[0].id, kind: "onboarding", state: "active", subject: { name: "Ari New" }, anchorDate: "2026-12-14" },
        { ticketId: inserted[1].id, kind: "offboarding", state: "requested", subject: { name: "Bo Leaving" }, anchorDate: "2026-12-11" },
      ])
      .returning({ id: runbooks.id });
    await db.execute(sql`update ${tickets} set runbook_id = ${onboarding.id} where id = ${inserted[0].id}`);
    await db.execute(sql`update ${tickets} set runbook_id = ${offboarding.id} where id = ${inserted[1].id}`);
    for (let i = 2; i < inserted.length; i++) {
      const pick = r.next();
      if (pick < 0.4) continue;
      const runbookId = pick < 0.7 ? onboarding.id : offboarding.id;
      const taskKey = r.next() < 0.8 ? `task_${i}` : null;
      await db.execute(sql`update ${tickets} set runbook_id = ${runbookId}, task_key = ${taskKey} where id = ${inserted[i].id}`);
    }
    // Merges and links (v1.3): a few tickets merged into others, and links of
    // several types, including a removed one (which no longer counts) and
    // tickets at either end of a link.
    for (let i = 10; i < 16; i++) {
      await db.execute(sql`update ${tickets} set merged_into_id = ${inserted[i + 20].id}, merged_at = ${NOW.toISOString()}::timestamptz where id = ${inserted[i].id}`);
    }
    const link = (from: number, to: number, type: (typeof ticketLinks.$inferInsert)["type"], removed = false) => ({
      sourceId: inserted[from].id,
      targetId: inserted[to].id,
      type,
      createdByType: "user" as const,
      removedAt: removed ? NOW : null,
    });
    await db.insert(ticketLinks).values([
      link(10, 30, "merged_into"),
      link(11, 31, "merged_into"),
      link(40, 41, "duplicate_of"),
      link(42, 41, "duplicate_of"),
      link(43, 44, "related"),
      link(45, 44, "related", true),
      link(46, 47, "related", true),
      link(48, 49, "split_from"),
      link(50, 51, "cloned_from"),
      link(52, 53, "parent_of"),
      link(52, 54, "related"),
    ]);
    // Postgres keeps microseconds; a JS Date doesn't. Both sides must cut them the same way.
    await db.execute(sql`update ${tickets} set ${sql.identifier("updated_at")} = updated_at + interval '0.000789 seconds' where number % 3 = 0`);

    const workflows = await import("@/lib/services/workflows");
    facts = await workflows.loadAllTicketFacts(NOW);
    fullCatalog = await workflows.loadFieldCatalog();
    viewCatalog = Object.fromEntries(Object.entries(fullCatalog).filter(([, info]) => !info.archived));
  }, 180_000);

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
  }, 60_000);

  /** Values to compare against, per type. */
  function wantedFor(info: FieldInfo): unknown[] {
    switch (info.type) {
      case "text":
        return ["vpn", "VPN ", "network", "", "call", "42", "a,b", "[object object]", "true", "robot arm, again", "  sam  "];
      case "enum":
        return [...(info.options ?? []).map((o) => o.value), "Laptop", "NOPE", ""];
      case "number":
        return [12, "12", 0, -3.5, 1000, "abc", 7, 0.5, 5, 1.5];
      case "date":
        return [
          "2026-12-05",
          "2027-01-15",
          "2026-11-01",
          "2026-03-02",
          "2026-12-05T10:00:00Z",
          "2026-12-05T10:00:00.123Z",
          "garbage",
          { $daysAgo: 30 },
          { $daysAgo: 0 },
          { $daysAgo: 7 },
        ];
      case "boolean":
        return [true, false, "true"];
      case "list":
        return ["vpn", "VPN", "remote", "", "printer", "email", "1", "[object object]", "duplicate_of", "related", "Parent_Of", "merged_into"];
      case "user":
        return [{ $me: true }, KIM, LEO, KIM.toUpperCase(), ""];
      case "team":
        return [{ $myTeams: true }, T.it, T.infra, T.network, T.hr, T.old, T.desk, T.infra.toUpperCase(), ""];
    }
  }

  /** Every single condition worth trying: each field, each operator its type allows, many values. */
  function leafConditions(): Condition[] {
    const fields: FieldInfo[] = [
      ...Object.values(fullCatalog),
      { field: "custom.ghost", label: "Gone", type: "text", custom: true }, // a field that no longer exists
    ];
    const out: Condition[] = [];
    const r = random(7);
    for (const info of fields) {
      const values = wantedFor(info);
      for (const op of OPS_BY_TYPE[info.type]) {
        if (op === "changed_to") continue;
        if (op === "is_empty" || op === "is_not_empty") {
          out.push({ field: info.field, op });
        } else if (op === "in" || op === "not_in" || (info.type === "list" && op === "eq")) {
          for (let i = 0; i < 6; i++) out.push({ field: info.field, op, value: [r.pick(values), r.pick(values)] as Condition["value"] });
          out.push({ field: info.field, op, value: [] });
        } else {
          for (const value of values) out.push({ field: info.field, op, value: value as Condition["value"] });
        }
      }
    }
    return out.map((c) => (ConditionsSchema.parse({ all: [c] }) as { all: ConditionNode[] }).all[0] as Condition);
  }

  /** Random nested groups made of those conditions. */
  function nestedConditions(leaves: Condition[], count: number): Conditions[] {
    const r = random(11);
    const group = (depth: number): ConditionNode => {
      const size = 1 + Math.floor(r.next() * 4);
      const kids = Array.from({ length: size }, () => (depth < 3 && r.next() < 0.3 ? group(depth + 1) : r.pick(leaves)));
      return r.next() < 0.5 ? { all: kids } : { any: kids };
    };
    const out: Conditions[] = [{ all: [] }, { any: [] }, { all: [{ any: [] }] }];
    for (let i = 0; i < count; i++) out.push(ConditionsSchema.parse(group(1)));
    // The spec's examples.
    out.push(
      ConditionsSchema.parse({
        all: [
          { field: "status", op: "in", value: ["new", "open", "pending"] },
          { field: "created_at", op: "lt", value: { $daysAgo: 30 } },
          { field: "assignee", op: "eq", value: { $me: true } },
        ],
      }),
      ConditionsSchema.parse({
        all: [
          { field: "status", op: "in", value: ["new", "open", "pending"] },
          { field: "created_at", op: "lt", value: { $daysAgo: 45 } },
          { field: "priority", op: "in", value: ["high", "urgent"] },
          { field: "assignee", op: "is_empty" },
        ],
      }),
      // The seeded "My departments' unassigned" view.
      ConditionsSchema.parse({
        all: [
          { field: "status", op: "in", value: ["new", "open", "pending"] },
          { field: "team", op: "in", value: [{ $myTeams: true }] },
          { field: "assignee", op: "is_empty" },
        ],
      }),
    );
    return out;
  }

  /** Runs many conditions in one query: one boolean column per condition. */
  async function sqlMatches(list: Conditions[], catalog: FieldCatalog, me: string | null): Promise<Set<string>[]> {
    const results: Set<string>[] = list.map(() => new Set());
    const CHUNK = 40;
    for (let start = 0; start < list.length; start += CHUNK) {
      const chunk = list.slice(start, start + CHUNK);
      const columns = chunk.map((c, i) => sql`${compileConditions(c, catalog, { me, myTeams: myTeamsOf(me), now: NOW })} as ${sql.identifier(`m${i}`)}`);
      const rows = (await db.execute(sql`select ${tickets.id} as id, ${sql.join(columns, sql`, `)} from ${tickets}`)) as unknown as Record<
        string,
        unknown
      >[];
      for (const row of rows) {
        chunk.forEach((_, i) => {
          const value = row[`m${i}`];
          if (value !== true && value !== false) throw new Error(`Condition returned ${String(value)}, not true or false`);
          if (value) results[start + i].add(row.id as string);
        });
      }
    }
    return results;
  }

  function jsMatches(conditions: Conditions, catalog: FieldCatalog, me: string | null): Set<string> {
    const out = new Set<string>();
    for (const [id, f] of facts) {
      if (evaluateConditions(conditions, { values: f.values, catalog }, undefined, { me, myTeams: myTeamsOf(me), now: NOW })) out.add(id);
    }
    return out;
  }

  function compare(list: Conditions[], catalog: FieldCatalog, me: string | null, fromSql: Set<string>[]) {
    const problems: string[] = [];
    list.forEach((conditions, i) => {
      const fromJs = jsMatches(conditions, catalog, me);
      const differ = [...new Set([...fromJs, ...fromSql[i]])].filter((id) => fromJs.has(id) !== fromSql[i].has(id));
      if (differ.length) {
        const fields = new Set<string>();
        JSON.stringify(conditions, (key, value) => (key === "field" && fields.add(value), value));
        const id = differ[0];
        const values = Object.fromEntries([...fields].map((f) => [f, facts.get(id)!.values[f]]));
        problems.push(
          `${JSON.stringify(conditions)} as ${me ?? "nobody"}: ${differ.length} differ; ticket ${id} JS=${fromJs.has(id)} SQL=${fromSql[i].has(id)} values=${JSON.stringify(values)}`,
        );
      }
    });
    expect(problems.slice(0, 15)).toEqual([]);
  }

  it("has a varied fixture (every SLA status, both sides of the 30-day boundary)", () => {
    const statuses = new Set([...facts.values()].map((f) => f.values.sla_status));
    expect(statuses).toEqual(new Set(["on_track", "breaching_soon", "breached", "met", null]));
    expect(facts.size).toBe(90);
  });

  it("agrees on every single condition, for three viewers, with archived fields kept (workflows)", async () => {
    const list = leafConditions().map((c): Conditions => ({ all: [c] }));
    expect(list.length).toBeGreaterThan(500);
    for (const me of [KIM, LEO, null]) compare(list, fullCatalog, me, await sqlMatches(list, fullCatalog, me));
  });

  it("agrees with archived fields left out (views: their conditions count as empty)", async () => {
    const list = leafConditions()
      .filter((c) => c.field === "custom.old_field" || c.field === "custom.ghost" || c.field === "status")
      .map((c): Conditions => ({ all: [c] }));
    compare(list, viewCatalog, KIM, await sqlMatches(list, viewCatalog, KIM));
    // "Old field is empty" matches every ticket once the field is archived.
    const [all] = await sqlMatches([{ all: [{ field: "custom.old_field", op: "is_empty" }] }], viewCatalog, KIM);
    expect(all.size).toBe(90);
  });

  it("agrees on random nested groups", async () => {
    const list = nestedConditions(leafConditions(), 300);
    for (const me of [KIM, null]) compare(list, viewCatalog, me, await sqlMatches(list, viewCatalog, me));
  });

  it("rolls a department up to its sub-departments, and reads $myTeams per viewer", async () => {
    const teamOf = new Map([...facts].map(([id, f]) => [id, f.values.team as string | null]));
    const pick = (ids: Set<string>) => new Set([...ids].map((id) => teamOf.get(id)));
    const [itRollup, mine, notMine, empty] = await sqlMatches(
      [
        { all: [{ field: "team", op: "eq", value: T.it }] },
        { all: [{ field: "team", op: "in", value: [{ $myTeams: true }] }] },
        { all: [{ field: "team", op: "not_in", value: [{ $myTeams: true }] }] },
        { all: [{ field: "team", op: "is_empty" }] },
      ],
      fullCatalog,
      LEO,
    );
    expect(pick(itRollup)).toEqual(new Set([T.it, T.infra, T.network]));
    // Leo is in Network and HR: HR's archived sub-department counts too.
    expect(pick(mine)).toEqual(new Set([T.network, T.hr, T.old]));
    expect(pick(notMine)).toEqual(new Set([null, T.desk, T.it, T.infra]));
    expect(pick(empty)).toEqual(new Set([null]));
  });

  it("reads the runbook fields: kind and state from the runbook, task or not, created via, confidential, due", async () => {
    const [onboardingTickets, activeTasks, offboardingRequested, confidential, overdue] = await sqlMatches(
      [
        { all: [{ field: "runbook_kind", op: "eq", value: "onboarding" }] },
        { all: [{ field: "runbook_state", op: "eq", value: "active" }, { field: "is_runbook_task", op: "eq", value: true }] },
        { all: [{ field: "runbook_kind", op: "eq", value: "offboarding" }, { field: "runbook_state", op: "eq", value: "requested" }] },
        { all: [{ field: "confidential", op: "eq", value: true }] },
        { all: [{ field: "due_at", op: "lt", value: { $daysAgo: 0 } }] },
      ],
      fullCatalog,
      null,
    );
    const values = (ids: Set<string>, field: string) => new Set([...ids].map((id) => facts.get(id)!.values[field]));
    expect(onboardingTickets.size).toBeGreaterThan(1);
    expect(values(onboardingTickets, "runbook_kind")).toEqual(new Set(["onboarding"]));
    expect(values(activeTasks, "is_runbook_task")).toEqual(new Set([true]));
    expect(values(offboardingRequested, "runbook_state")).toEqual(new Set(["requested"]));
    expect(values(confidential, "confidential")).toEqual(new Set([true]));
    expect(overdue.size).toBeGreaterThan(0);
    // A ticket outside any runbook has no kind and is no task.
    const plain = [...facts].find(([, f]) => f.values.runbook_kind === null)!;
    expect(plain[1].values.is_runbook_task).toBe(false);
  });

  it("reads merges and links: is merged, and link types at either end of an active link", async () => {
    const [merged, notMerged, duplicate, related, anyLink, noLink] = await sqlMatches(
      [
        { all: [{ field: "is_merged", op: "eq", value: true }] },
        { all: [{ field: "is_merged", op: "eq", value: false }] },
        { all: [{ field: "link_type", op: "contains", value: "duplicate_of" }] },
        { all: [{ field: "link_type", op: "contains", value: "related" }] },
        { all: [{ field: "link_type", op: "is_not_empty" }] },
        { all: [{ field: "link_type", op: "is_empty" }] },
      ],
      fullCatalog,
      null,
    );
    expect(merged.size).toBe(6);
    expect(notMerged.size).toBe(84);
    // Both duplicates and the ticket they duplicate.
    expect(duplicate.size).toBe(3);
    // 43, 44, 52, 54: the removed links (45 and 46-47) don't count.
    expect(related.size).toBe(4);
    expect(anyLink.size + noLink.size).toBe(90);
    for (const id of merged) expect(facts.get(id)!.values.is_merged).toBe(true);
    for (const id of duplicate) expect(facts.get(id)!.values.link_type).toContain("duplicate_of");
  });

  it("binds values and custom keys as parameters, never as SQL text", () => {
    const nasty = "x'); drop table tickets; --";
    const query = db
      .select({ id: tickets.id })
      .from(tickets)
      .where(
        compileConditions(
          {
            all: [
              { field: "custom.notes", op: "eq", value: nasty },
              { field: "subject", op: "contains", value: nasty },
              { field: `custom.${nasty}`, op: "is_not_empty" },
            ],
          },
          { ...fullCatalog, [`custom.${nasty}`]: { field: `custom.${nasty}`, label: "x", type: "text", custom: true } },
          { now: NOW },
        ),
      )
      .toSQL();
    expect(query.sql).not.toContain("drop table");
    expect(query.params).toContain(nasty);
  });
});

