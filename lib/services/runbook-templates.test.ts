// The runbook template step rules: unique keys, dependencies on real steps,
// and no loops.

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));

const { taskListIssues } = await import("./runbook-templates");

const t = (key: string, ...dependsOn: string[]) => ({ key, dependsOn });

describe("runbook template steps", () => {
  it("accepts a list whose steps wait for earlier and later steps", () => {
    expect(taskListIssues([t("laptop", "account"), t("account"), t("welcome", "laptop", "account")])).toEqual({});
  });

  it("refuses a repeated key", () => {
    expect(taskListIssues([t("account"), t("account")])).toEqual({ "tasks.1.key": 'Another step already uses the key "account"' });
  });

  it("refuses waiting for a step that doesn't exist, or for itself", () => {
    expect(taskListIssues([t("account", "ghost")])).toEqual({ "tasks.0.dependsOn": 'There\'s no step with the key "ghost"' });
    expect(taskListIssues([t("account", "account")])).toEqual({ "tasks.0.dependsOn": "A step can't wait for itself" });
  });

  it("refuses a loop, however long, and names it", () => {
    const issues = taskListIssues([t("a", "c"), t("b", "a"), t("c", "b"), t("d")]);
    expect(Object.values(issues)).toEqual(["These steps wait for each other in a loop: a → c → b → a"]);
  });
});
