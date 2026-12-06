// HR Runbooks, end to end: an agent starts an onboarding runbook from the
// inbox, checks the task plan first, and lands on the runbook ticket.
// - "Start runbook" only works on a fresh preview: changing a detail asks
//   for a new one.
// - The Runbook panel lists every task by phase, with a progress bar.
// - A task ticket says which runbook it belongs to, shows when it's waiting
//   on other tasks, and takes internal notes only.
// - Changing the start date moves the open tasks; cancelling closes them.
// The rules behind this (due dates, unblocking, confidential exits) are in
// lib/services/runbooks.db.test.ts and lib/runbooks/*.test.ts.

import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { ensureAdmin } from "./fixtures";

test.describe.configure({ mode: "serial" });

const RUN = Date.now();
const PERSON = `Jordan Lee ${RUN}`;

// The app's own database for this run (serve.mjs names it after the port).
const appDb = (() => {
  const url = new URL(process.env.E2E_DATABASE_URL!);
  url.pathname = `/unseat_e2e_${process.env.E2E_PORT || 3100}`;
  return postgres(url.toString(), { max: 1, onnotice: () => {} });
})();
test.afterAll(() => appDb.end());

/** A Monday about five weeks out, so no task in the plan is already overdue. */
function startDate(weeksOut = 5): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + weeksOut * 7);
  d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7));
  return d.toISOString().slice(0, 10);
}

/** Light and dark screenshots of one element, once colour transitions have settled. */
async function screenshots(page: Page, target: ReturnType<Page["locator"]>, name: string) {
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
    await target.screenshot({ path: `docs/screenshots/step16-runbooks-${name}-${theme}.png` });
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

let runbookUrl = "";

test("an agent previews the task plan, then starts an onboarding runbook", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await ensureAdmin(page);
  await page.goto("/tickets");
  await page.getByRole("link", { name: "New runbook" }).click();
  await expect(page).toHaveURL(/\/runbooks\/new$/);

  await expect(page.getByRole("group", { name: "Kind" }).getByRole("button", { name: "Onboarding" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("combobox", { name: "Template" })).toContainText("Standard onboarding (13 tasks)");
  const startButton = page.getByRole("button", { name: "Start runbook" });
  await expect(startButton).toBeDisabled();

  await page.getByLabel("Name", { exact: true }).fill(PERSON);
  await page.getByLabel("Job title").fill("Field engineer");
  await page.getByLabel("Their department").fill("Field service");
  await page.getByLabel("Employment type").fill("Employee");
  await page.getByLabel("Manager's name").fill("Priya Shah");
  await page.getByLabel("Manager's email").fill("priya.shah@acme-robotics.example");
  await page.getByLabel("Start date").fill(startDate());
  await page.getByLabel("HR name").fill("Hana Ruiz");
  await page.getByLabel("HR email").fill("hana.ruiz@acme-robotics.example");

  await page.getByRole("button", { name: "Preview tasks" }).click();
  const status = page.getByRole("status").filter({ hasText: /tasks planned|Preview again|Starting/ });
  await expect(status).toHaveText(/^\d+ tasks planned\.$/);
  const planned = page.getByRole("list", { name: "Planned tasks" }).getByRole("listitem");
  await expect(planned.first()).toBeVisible();
  const plannedCount = await planned.count();
  expect(plannedCount).toBeGreaterThan(5);
  await expect(planned.filter({ hasText: /^Order and image the laptop/ })).toContainText("Waits for");
  await expect(startButton).toBeEnabled();
  // Tall enough for the whole form: the sticky Task plan card would move in a scrolled capture.
  await page.setViewportSize({ width: 1280, height: 1700 });
  await screenshots(page, page.locator("main"), "new");
  await page.setViewportSize({ width: 1280, height: 1000 });

  // Any change makes the preview stale.
  await page.getByLabel("Job title").fill("Senior field engineer");
  await expect(status).toHaveText("Details changed. Preview again before starting.");
  await expect(startButton).toBeDisabled();
  await page.getByRole("button", { name: "Preview again" }).click();
  await expect(status).toHaveText(`${plannedCount} tasks planned.`);

  await startButton.click();
  await expect(page).toHaveURL(/\/tickets\/\d+$/, { timeout: 30_000 });
  runbookUrl = page.url();

  const panel = page.getByRole("region", { name: "Onboarding runbook" });
  await expect(panel).toBeVisible();
  await expect(panel.getByText("In progress", { exact: true })).toBeVisible();
  await expect(panel.getByRole("progressbar", { name: "Tasks done" })).toHaveAttribute("aria-valuenow", "0");
  await expect(panel.getByRole("list", { name: "Before the start date" }).getByRole("link").first()).toBeVisible();
  // One link per task (the Evidence report link is the other link on the panel).
  await expect(panel.getByRole("link", { name: /^#\d+ / })).toHaveCount(plannedCount);
  await expect(panel.getByRole("link", { name: "Evidence report" })).toBeVisible();
  // A running runbook resolves itself when its last task is done.
  await expect(page.getByRole("button", { name: "Resolve ticket" })).toHaveCount(0);
  await expect(page.getByText("Shortcuts", { exact: true }).locator("..").filter({ visible: true })).not.toContainText("Resolve");

  // One task ticket per planned task, each created by the runbook.
  const number = Number(runbookUrl.split("/").pop());
  const [{ count }] = await appDb`
    select count(*)::int as count from tickets t
    join runbooks r on r.id = t.runbook_id
    join tickets rt on rt.id = r.ticket_id
    where rt.number = ${number} and t.task_key is not null and t.created_via = 'runbook'`;
  expect(count).toBe(plannedCount);

  await screenshots(page, panel, "panel");
});

test("a task ticket shows its runbook, its wait, and takes notes only", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await ensureAdmin(page);
  await page.goto(runbookUrl);
  const runbookNumber = runbookUrl.split("/").pop();

  await page.getByRole("region", { name: "Onboarding runbook" }).getByRole("link", { name: /Order and image the laptop/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(`Order and image the laptop: ${PERSON}`);
  await expect(page.getByText(`Task of runbook #${runbookNumber}`)).toBeVisible();
  await expect(page.getByText("Waiting on other tasks")).toBeVisible();
  await expect(page.getByText(/^Due /)).toBeVisible();

  // No Reply/Internal note switch: nothing on a task is emailed.
  await expect(page.getByRole("group", { name: "Message type" })).toHaveCount(0);
  await expect(page.getByText("Runbook tasks take notes only. Nothing here is emailed.")).toBeVisible();
  // The shortcut hint offers no Reply key either.
  const hints = page.getByText("Shortcuts", { exact: true }).locator("..").filter({ visible: true });
  await expect(hints).toContainText("Internal note");
  await expect(hints).not.toContainText("Reply");
  await screenshots(page, page.locator("main"), "task");

  await page.getByRole("link", { name: `runbook #${runbookNumber}` }).click();
  await expect(page).toHaveURL(runbookUrl);
});

test("changing the start date moves the open tasks; cancelling closes them", async ({ page }) => {
  await ensureAdmin(page);
  await page.goto(runbookUrl);
  const panel = page.getByRole("region", { name: "Onboarding runbook" });
  const number = Number(runbookUrl.split("/").pop());
  const dueDates = () => appDb`
    select t.task_key, t.due_at from tickets t join runbooks r on r.id = t.runbook_id join tickets rt on rt.id = r.ticket_id
    where rt.number = ${number} and t.task_key is not null order by t.task_key`;
  const before = await dueDates();

  await panel.getByRole("button", { name: "Change start date" }).click();
  const dialog = page.getByRole("dialog", { name: "Change the start date" });
  await dialog.getByLabel("Start date").fill(startDate(6));
  await dialog.getByRole("button", { name: "Change date" }).click();
  await expect(dialog).toBeHidden();
  await expect(panel.getByRole("status")).toHaveText(`Date changed. ${before.length} open tasks moved.`);
  const after = await dueDates();
  expect(after.every((t, i) => t.due_at.getTime() > before[i].due_at.getTime())).toBe(true);

  await panel.getByRole("button", { name: "Cancel runbook" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Cancel this runbook?" });
  await confirm.getByLabel("Reason (optional)").fill("Offer withdrawn");
  // "Keep runbook" leaves everything as it was.
  await confirm.getByRole("button", { name: "Keep runbook" }).click();
  await expect(confirm).toBeHidden();
  await panel.getByRole("button", { name: "Cancel runbook" }).click();
  await confirm.getByLabel("Reason (optional)").fill("Offer withdrawn");
  await confirm.getByRole("button", { name: "Cancel runbook" }).click();

  await expect(panel.getByText("Cancelled", { exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Cancel runbook" })).toHaveCount(0);
  const open = await appDb`
    select count(*)::int as count from tickets t join runbooks r on r.id = t.runbook_id join tickets rt on rt.id = r.ticket_id
    where rt.number = ${number} and t.status not in ('resolved', 'closed')`;
  expect(open[0].count).toBe(0);
});
