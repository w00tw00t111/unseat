import { describe, expect, it } from "vitest";
import { OFFICE_HOURS, type BusinessCalendar } from "@/lib/sla/calendar";
import { newlyUnblocked, planTasks, taskApplies, type RunbookFacts, type TaskProgress, type TemplateTask } from "./plan";

const calendar: BusinessCalendar = { timezone: "America/New_York", weeklyHours: OFFICE_HOURS, holidays: [] };
const facts: RunbookFacts = { kind: "onboarding", confidential: false, employmentType: "Contractor", location: "Remote" };

function task(key: string, extra: Partial<TemplateTask> = {}): TemplateTask {
  return {
    key,
    title: key,
    bodyMd: "",
    ownerKind: "department",
    ownerTeamId: null,
    ownerUserId: null,
    ownerStakeholderRole: null,
    offsetDays: 0,
    dueTime: null,
    dependsOn: [],
    conditions: { all: [] },
    day1Blocking: false,
    isApproval: false,
    position: 0,
    ...extra,
  };
}

describe("template task conditions", () => {
  it("includes a task with no conditions, or conditions that match", () => {
    expect(taskApplies(task("a"), facts)).toBe(true);
    expect(taskApplies(task("a", { conditions: null }), facts)).toBe(true);
    expect(taskApplies(task("a", { conditions: { all: [{ field: "runbook.location", op: "eq", value: "Remote" }] } }), facts)).toBe(true);
  });

  it("leaves out a task whose conditions don't match", () => {
    const officeOnly = task("badge", { conditions: { all: [{ field: "runbook.location", op: "neq", value: "Remote" }] } });
    expect(taskApplies(officeOnly, facts)).toBe(false);
    const employeesOnly = task("benefits", { conditions: { any: [{ field: "runbook.employment_type", op: "eq", value: "Employee" }] } });
    expect(taskApplies(employeesOnly, facts)).toBe(false);
    expect(taskApplies(task("x", { conditions: { all: [{ field: "runbook.kind", op: "eq", value: "offboarding" }] } }), facts)).toBe(false);
  });
});

describe("planTasks", () => {
  const input = { kind: "onboarding" as const, anchorDate: "2026-12-14", cutoffAt: null, calendar, facts };

  it("dates each task from the start date and orders them by due date", () => {
    const { tasks, skipped } = planTasks(
      [task("day1", { offsetDays: 0, position: 0 }), task("laptop", { offsetDays: -9, position: 1 }), task("checkin", { offsetDays: 21, position: 2 })],
      input,
    );
    expect(skipped).toEqual([]);
    expect(tasks.map((t) => [t.key, t.dueDate])).toEqual([
      ["laptop", "2026-12-01"],
      ["day1", "2026-12-14"],
      ["checkin", "2027-01-12"],
    ]);
    // Close of business, 17:00 EST.
    expect(tasks[1].dueAt.toISOString()).toBe("2026-12-14T22:00:00.000Z");
  });

  it("marks tasks with dependencies blocked, and drops dependencies on tasks left out", () => {
    const { tasks, skipped } = planTasks(
      [
        task("approve", { offsetDays: -10 }),
        task("badge", { offsetDays: -3, conditions: { all: [{ field: "runbook.location", op: "eq", value: "Office" }] } }),
        task("laptop", { offsetDays: -9, dependsOn: ["approve"] }),
        task("desk_tour", { offsetDays: 0, dependsOn: ["badge"] }),
        task("self", { offsetDays: 1, dependsOn: ["self"] }),
      ],
      input,
    );
    expect(skipped).toEqual(["badge"]);
    const byKey = Object.fromEntries(tasks.map((t) => [t.key, t]));
    expect(byKey.laptop).toMatchObject({ blocked: true, dependsOn: ["approve"] });
    expect(byKey.desk_tour).toMatchObject({ blocked: false, dependsOn: [] });
    expect(byKey.self).toMatchObject({ blocked: false, dependsOn: [] });
    expect(byKey.approve.blocked).toBe(false);
  });

  it("puts same-day tasks in template order", () => {
    const { tasks } = planTasks([task("b", { position: 2 }), task("a", { position: 1 })], input);
    expect(tasks.map((t) => t.key)).toEqual(["a", "b"]);
  });
});

describe("newlyUnblocked", () => {
  it("releases a task once every dependency is done, in any order", () => {
    const tasks: TaskProgress[] = [
      { key: "account", dependsOn: [], blocked: false, state: "done" },
      { key: "laptop", dependsOn: [], blocked: false, state: "open" },
      { key: "enroll", dependsOn: ["account", "laptop"], blocked: true, state: "open" },
      { key: "mfa", dependsOn: ["account"], blocked: true, state: "open" },
    ];
    expect(newlyUnblocked(tasks)).toEqual(["mfa"]);
    tasks[1] = { ...tasks[1], state: "done" };
    expect(newlyUnblocked(tasks)).toEqual(["enroll", "mfa"]);
  });

  it("never releases a task behind a rejected approval, and ignores tasks already released or closed", () => {
    expect(
      newlyUnblocked([
        { key: "approve", dependsOn: [], blocked: false, state: "rejected" },
        { key: "laptop", dependsOn: ["approve"], blocked: true, state: "open" },
        { key: "done_early", dependsOn: ["approve"], blocked: true, state: "done" },
        { key: "free", dependsOn: ["missing"], blocked: true, state: "open" },
      ]),
    ).toEqual(["free"]);
  });
});
