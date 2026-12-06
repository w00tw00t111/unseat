// "$me" and "$daysAgo" tokens, the new built-in fields, and the SLA status
// definition. The SQL side is checked against these in conditions-sql.db.test.ts.

import { describe, expect, it } from "vitest";
import {
  buildFieldCatalog,
  ConditionsSchema,
  evaluateConditions,
  resolveTokens,
  validateConditions,
  type Conditions,
  type TicketFacts,
} from "./conditions";
import { slaStatusOf, type SlaStatusColumns } from "./sla-status";

const catalog = buildFieldCatalog([{ key: "owner", label: "Owner", type: "agent" }]);
const KIM = "11111111-1111-4111-8111-111111111111";
const LEO = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-05T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

const facts = (values: Record<string, unknown>): TicketFacts => ({ catalog, values });
const parse = (c: unknown) => ConditionsSchema.parse(c);

describe("tokens", () => {
  it("parse in the schema, alone and inside lists", () => {
    expect(() =>
      parse({
        all: [
          { field: "assignee", op: "eq", value: { $me: true } },
          { field: "assignee", op: "in", value: [{ $me: true }, LEO] },
          { field: "created_at", op: "lt", value: { $daysAgo: 30 } },
        ],
      }),
    ).not.toThrow();
    expect(() => parse({ all: [{ field: "assignee", op: "eq", value: { $me: false } }] })).toThrow();
    expect(() => parse({ all: [{ field: "created_at", op: "lt", value: { $daysAgo: -1 } }] })).toThrow();
    expect(() => parse({ all: [{ field: "created_at", op: "lt", value: { $daysAgo: 1.5 } }] })).toThrow();
    expect(() => parse({ all: [{ field: "created_at", op: "lt", value: { $daysAgo: 3651 } }] })).toThrow();
    expect(() => parse({ all: [{ field: "assignee", op: "eq", value: { $me: true, extra: 1 } }] })).toThrow();
  });

  it("are only valid where they make sense", () => {
    const issues = (c: unknown) => validateConditions(parse(c), catalog).map((i) => i.message);
    expect(issues({ all: [{ field: "assignee", op: "eq", value: { $me: true } }] })).toEqual([]);
    expect(issues({ all: [{ field: "custom.owner", op: "neq", value: { $me: true } }] })).toEqual([]);
    expect(issues({ all: [{ field: "updated_at", op: "gt", value: { $daysAgo: 7 } }] })).toEqual([]);
    expect(issues({ all: [{ field: "subject", op: "eq", value: { $me: true } }] })).toEqual([`"Me" only works with people fields.`]);
    expect(issues({ all: [{ field: "priority", op: "eq", value: { $daysAgo: 3 } }] })).toEqual([`"Days ago" only works with dates.`]);
    expect(issues({ all: [{ field: "assignee", op: "changed_to", value: { $me: true } }] })).toEqual([`"changed to" needs a fixed value.`]);
  });

  it("resolve to the viewer and to a time before now", () => {
    const resolved = resolveTokens(
      parse({ all: [{ field: "assignee", op: "in", value: [{ $me: true }, LEO] }, { field: "created_at", op: "lt", value: { $daysAgo: 30 } }] }),
      { me: KIM, now: NOW },
    );
    expect(resolved).toEqual({
      all: [
        { field: "assignee", op: "in", value: [KIM, LEO] },
        { field: "created_at", op: "lt", value: new Date(NOW.getTime() - 30 * DAY).toISOString() },
      ],
    });
  });

  it("$me means whoever is looking, and nobody without a viewer", () => {
    const mine: Conditions = parse({ all: [{ field: "assignee", op: "eq", value: { $me: true } }] });
    const ticket = facts({ assignee: KIM });
    expect(evaluateConditions(mine, ticket, undefined, { me: KIM })).toBe(true);
    expect(evaluateConditions(mine, ticket, undefined, { me: LEO })).toBe(false);
    expect(evaluateConditions(mine, ticket)).toBe(false);
    // Unassigned tickets aren't "mine" for anyone, even nobody.
    expect(evaluateConditions(mine, facts({ assignee: null }))).toBe(false);
  });

  it("$daysAgo compares exact times, and calendar days for 'is'", () => {
    const older = parse({ all: [{ field: "created_at", op: "lt", value: { $daysAgo: 30 } }] });
    const at = (ms: number) => facts({ created_at: new Date(NOW.getTime() - ms).toISOString() });
    expect(evaluateConditions(older, at(30 * DAY + 1), undefined, { now: NOW })).toBe(true);
    expect(evaluateConditions(older, at(30 * DAY), undefined, { now: NOW })).toBe(false);
    expect(evaluateConditions(older, at(30 * DAY - 1), undefined, { now: NOW })).toBe(false);
    const onThatDay = parse({ all: [{ field: "created_at", op: "eq", value: { $daysAgo: 2 } }] });
    expect(evaluateConditions(onThatDay, facts({ created_at: "2026-12-03T23:59:59.000Z" }), undefined, { now: NOW })).toBe(true);
    expect(evaluateConditions(onThatDay, facts({ created_at: "2026-12-04T00:00:00.000Z" }), undefined, { now: NOW })).toBe(false);
  });

  it("leave existing rules exactly as they were", () => {
    const rule = parse({ all: [{ field: "priority", op: "gt", value: "normal" }, { field: "assignee", op: "is_empty" }] });
    expect(resolveTokens(rule, { me: KIM, now: NOW })).toEqual(rule);
    expect(evaluateConditions(rule, facts({ priority: "urgent", assignee: null }))).toBe(true);
  });
});

describe("new built-in fields", () => {
  it("offers Last updated and SLA in the catalog", () => {
    expect(catalog.updated_at).toMatchObject({ type: "date", label: "Last updated" });
    expect(catalog.sla_status.options?.map((o) => o.value)).toEqual(["on_track", "breaching_soon", "breached", "met"]);
    expect(validateConditions(parse({ all: [{ field: "sla_status", op: "eq", value: "breaching_soon" }] }), catalog)).toEqual([]);
    expect(validateConditions(parse({ all: [{ field: "sla_status", op: "eq", value: "late" }] }), catalog)).toHaveLength(1);
  });

  it("won't let a rule watch them change (they move on their own)", () => {
    for (const field of ["updated_at", "sla_status"]) {
      expect(validateConditions(parse({ all: [{ field, op: "changed_to" }] }), catalog).map((i) => i.message)).toEqual([
        `${catalog[field].label} isn't something a rule can watch change.`,
      ]);
    }
  });
});

describe("slaStatusOf", () => {
  const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
  const base: SlaStatusColumns = {
    status: "open",
    firstResponseAt: null,
    firstResponseDueAt: null,
    firstResponseWarnAt: null,
    firstResponseBreached: false,
    resolvedAt: null,
    resolutionDueAt: null,
    resolutionWarnAt: null,
    resolutionBreached: false,
    slaPausedAt: null,
  };
  const first = (dueIn: number, warnIn: number) => ({ firstResponseDueAt: at(dueIn), firstResponseWarnAt: at(warnIn) });
  const status = (t: Partial<SlaStatusColumns>) => slaStatusOf({ ...base, ...t }, NOW);

  it("has no status without targets", () => expect(status({})).toBeNull());
  it("is on track before the warning point", () => expect(status(first(60, 30))).toBe("on_track"));
  it("is breaching soon past the warning point", () => expect(status(first(60, -1))).toBe("breaching_soon"));
  it("is breached past due", () => expect(status(first(0, -30))).toBe("breached"));
  it("stays breached once marked, even if the due date moved", () => expect(status({ ...first(60, 30), firstResponseBreached: true })).toBe("breached"));
  it("has no status while paused, unless already breached", () => {
    expect(status({ ...first(-10, -30), slaPausedAt: at(-5) })).toBeNull();
    expect(status({ ...first(-10, -30), slaPausedAt: at(-5), firstResponseBreached: true })).toBe("breached");
  });
  it("is met when nothing ticks and a target was met on time", () => {
    expect(status({ ...first(60, 30), firstResponseAt: at(-1) })).toBe("met");
    expect(status({ status: "resolved", resolvedAt: at(-1), resolutionDueAt: at(10), resolutionWarnAt: at(5) })).toBe("met");
  });
  it("follows the clock still ticking after the first answer", () => {
    expect(status({ ...first(60, 30), firstResponseAt: at(-1), resolutionDueAt: at(100), resolutionWarnAt: at(-2) })).toBe("breaching_soon");
  });
  it("has no status when the only target was missed", () => {
    expect(status({ firstResponseDueAt: at(-60), firstResponseWarnAt: at(-90), firstResponseAt: at(-1) })).toBeNull();
  });
  it("puts breached before breaching soon when both clocks tick", () => {
    expect(status({ ...first(-1, -10), resolutionDueAt: at(100), resolutionWarnAt: at(-2) })).toBe("breached");
  });
});

describe("department field and $myTeams", () => {
  const IT = "aaaaaaaa-0000-4000-8000-000000000001";
  const NET = "aaaaaaaa-0000-4000-8000-000000000002";
  const HR = "aaaaaaaa-0000-4000-8000-000000000003";
  const OLD = "aaaaaaaa-0000-4000-8000-000000000004";
  const teamCatalog = buildFieldCatalog(
    [],
    [
      { id: IT, parentId: null, label: "IT", archived: false },
      { id: NET, parentId: IT, label: "IT › Network", archived: false },
      { id: HR, parentId: null, label: "HR", archived: false },
      { id: OLD, parentId: HR, label: "HR › Old", archived: true },
    ],
  );
  const on = (team: string | null, c: unknown, ctx: { me?: string; myTeams?: string[] } = {}, changes?: Record<string, { from: unknown; to: unknown }>) =>
    evaluateConditions(parse(c), { catalog: teamCatalog, values: { team } }, changes, { ...ctx, now: NOW });

  it("offers active departments with their path labels", () => {
    expect(teamCatalog.team.options).toEqual([
      { value: IT, label: "IT" },
      { value: NET, label: "IT › Network" },
      { value: HR, label: "HR" },
    ]);
  });

  it("rolls a department up to its sub-departments, never up the tree", () => {
    const isIt = { all: [{ field: "team", op: "eq", value: IT }] };
    expect(on(NET, isIt)).toBe(true);
    expect(on(IT, isIt)).toBe(true);
    expect(on(HR, isIt)).toBe(false);
    expect(on(IT, { all: [{ field: "team", op: "eq", value: NET }] })).toBe(false);
    expect(on(NET, { all: [{ field: "team", op: "neq", value: IT }] })).toBe(false);
    expect(on(null, { all: [{ field: "team", op: "is_empty" }] })).toBe(true);
    expect(on(null, { all: [{ field: "team", op: "not_in", value: [IT] }] })).toBe(true);
  });

  it("matches a move into a department (or below it) from outside", () => {
    const c = { all: [{ field: "team", op: "changed_to", value: IT }] };
    expect(on(NET, c, {}, { team: { from: HR, to: NET } })).toBe(true);
    expect(on(NET, c, {}, { team: { from: IT, to: NET } })).toBe(false); // already inside IT
  });

  it("resolves $myTeams per viewer, to nothing for a viewer with none", () => {
    const mine = { all: [{ field: "team", op: "in", value: [{ $myTeams: true }] }] };
    expect(resolveTokens(parse(mine), { myTeams: [HR] })).toEqual({ all: [{ field: "team", op: "in", value: [HR] }] });
    expect(on(OLD, mine, { myTeams: [HR] })).toBe(true); // archived sub-department still rolls up
    expect(on(NET, mine, { myTeams: [HR] })).toBe(false);
    expect(on(NET, mine, {})).toBe(false);
    expect(on(NET, { all: [{ field: "team", op: "not_in", value: [{ $myTeams: true }] }] }, {})).toBe(true);
  });

  it("validates department values and where $myTeams may go", () => {
    expect(validateConditions(parse({ all: [{ field: "team", op: "in", value: [{ $myTeams: true }] }] }), teamCatalog)).toEqual([]);
    expect(validateConditions(parse({ all: [{ field: "team", op: "eq", value: { $myTeams: true } }] }), teamCatalog)[0]?.message).toMatch(/is any of/);
    expect(validateConditions(parse({ all: [{ field: "assignee", op: "in", value: [{ $myTeams: true }] }] }), teamCatalog)[0]?.message).toMatch(/department field/);
    expect(validateConditions(parse({ all: [{ field: "team", op: "eq", value: "bbbbbbbb-0000-4000-8000-000000000009" }] }), teamCatalog)[0]?.message).toMatch(/doesn't exist/);
    expect(validateConditions(parse({ all: [{ field: "team", op: "eq", value: OLD }] }), teamCatalog)).toEqual([]); // archived stays valid in old rules
  });
});
