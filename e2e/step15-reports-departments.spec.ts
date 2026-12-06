// Step 15: departments in Reports. The breakdown groups by Department, with
// sub-departments rolled up into their parents ("IT › Network"), and a
// wallboard stores the departments its TV shows.
//
// Departments are seeded straight into the run's database, so this doesn't
// depend on the Departments settings page.

import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { ensureAdmin } from "./fixtures";

test.describe.configure({ mode: "serial" });

/** The database the server under test uses (same naming as e2e/serve.mjs). */
function database() {
  const url = new URL(process.env.E2E_DATABASE_URL || process.env.TEST_DATABASE_URL || "");
  url.pathname = `/unseat_e2e_${process.env.E2E_PORT || 3100}`;
  return postgres(url.toString(), { max: 1, onnotice: () => {} });
}

const db = database();
const PARENT = "E2E Facilities";
const CHILD = "E2E Lifts";
let page: Page;
let childId = "";

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await ensureAdmin(page);
  // Earlier runs: move their tickets back to no department, then remove them.
  await db`update tickets set team_id = null where team_id in (select id from teams where name like 'E2E %')`;
  await db`delete from teams where name like 'E2E %' and parent_id is not null`;
  await db`delete from teams where name like 'E2E %'`;
  const [parent] = await db`insert into teams (name, position) values (${PARENT}, 90) returning id`;
  const [child] = await db`insert into teams (name, parent_id) values (${CHILD}, ${parent.id}) returning id`;
  childId = child.id;
  // The newest ticket goes into the sub-department.
  await db`update tickets set team_id = ${child.id} where id = (select id from tickets order by created_at desc limit 1)`;
});

test.afterAll(async () => {
  await page?.close();
  await db.end();
});

test("groups the breakdown by department, rolling sub-departments into their parents", async () => {
  await page.goto(`/reports?range=30d&groupBy=team&team=${childId}`);
  const card = page.locator("#breakdown");
  await expect(card.getByText("A ticket counts under its department and each parent department, so the rows add up to more than the total.")).toBeVisible();
  // Filtered to the one sub-department: its ticket shows under the parent and under the child.
  const table = card.getByRole("table");
  const row = (label: string) => table.locator("tbody tr").filter({ has: page.getByRole("rowheader", { name: label, exact: true }) });
  await expect(row(PARENT)).toBeVisible();
  await expect(row(`${PARENT} › ${CHILD}`)).toBeVisible();
  // Exactly one ticket matches, so both rows say 1 created, and there's no third row adding them up.
  await expect(table.locator("tbody tr")).toHaveCount(2);
  for (const label of [PARENT, `${PARENT} › ${CHILD}`]) {
    await expect(row(label).getByRole("cell").first()).toHaveText("1");
  }

  // The Department filter offers the same chain labels.
  await expect(page.getByLabel("Department", { exact: true }).locator("option", { hasText: `${PARENT} › ${CHILD}` })).toHaveCount(1);
});

test("a wallboard keeps the departments ticked in its form", async () => {
  await page.goto("/reports/wallboards");
  await page.getByRole("button", { name: /New wallboard/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "New wallboard" });
  const departments = dialog.getByRole("group", { name: "Departments" });
  await expect(departments).toContainText("None ticked: the screen counts every department.");
  await departments.getByRole("checkbox", { name: `${PARENT} › ${CHILD}` }).click();
  await expect(departments).toContainText("A department includes the ones under it.");
  await dialog.getByLabel("Name").fill("E2E lifts screen");
  await dialog.getByRole("button", { name: "Make wallboard" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /Done|Close/ }).first().click();

  const [board] = await db`select filters from wallboards where name = 'E2E lifts screen' order by created_at desc limit 1`;
  expect(board.filters.team).toEqual([childId]);
  await db`delete from wallboards where name = 'E2E lifts screen'`;
});
