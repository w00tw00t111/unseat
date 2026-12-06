// Step 9b: the report builder, saved reports and dashboards. Builds a report
// from the settings panel (the preview follows each change), saves and
// shares it, changes it, pins it to a new dashboard and arranges the tiles.
// Who can see private items is covered by lib/services/reports-saved.db.test.ts.
//
// Works on whatever tickets earlier specs left behind, so it checks the
// shape of each chart rather than exact counts.

import { expect, test, type Page } from "@playwright/test";
import { ensureAdmin } from "./fixtures";

test.describe.configure({ mode: "serial" });

let page: Page;
let reportUrl = "";

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await ensureAdmin(page);
});

test.afterAll(async () => {
  await page?.close();
});

/** The segmented controls are real radio buttons, visually hidden inside their labels. */
const pick = (name: string) => page.locator("label").filter({ has: page.getByRole("radio", { name, exact: true }) });
const preview = () => page.getByRole("region", { name: "Preview" });

test("builds a report, and the preview follows every change", async () => {
  await page.goto("/reports");
  await page.getByRole("link", { name: "New report" }).click();
  await expect(page).toHaveURL(/\/reports\/new$/);
  await expect(page.getByRole("heading", { name: "New report", level: 1 })).toBeVisible();
  // It starts as one number: tickets created in the last 30 days.
  await expect(preview().getByTestId("report-number")).toBeVisible();
  await expect(preview().getByRole("heading", { name: "Tickets created" })).toBeVisible();

  // Bars need a field to split by, so picking them splits by category.
  await pick("Bars").click();
  await expect(page).toHaveURL(/chart=bar/);
  await expect(page).toHaveURL(/groupBy=category/);
  await expect(page.getByLabel("Split by field")).toHaveValue("category");
  await expect(preview().getByRole("heading", { name: "Tickets created by category" })).toBeVisible();
  await expect(preview().getByRole("list", { name: "Tickets created by category" }).getByRole("listitem").first()).toBeVisible();

  // Split by priority instead, over the last 90 days.
  await page.getByLabel("Split by field").selectOption("priority");
  await expect(preview().getByRole("heading", { name: "Tickets created by priority" })).toBeVisible();
  await page.getByLabel("Date range").selectOption("90d");
  await expect(page).toHaveURL(/range=90d/);

  // Over time turns the bars into lines, one per priority.
  await pick("Week").click();
  await expect(page).toHaveURL(/over=week/);
  await expect(pick("Line").getByRole("radio")).toBeChecked();
  await expect(preview().getByRole("heading", { name: "Tickets created by priority, per week" })).toBeVisible();

  // A snapshot metric has no history: it falls back to bars, and "over time" is off.
  await page.getByLabel("Metric").selectOption("tickets_open");
  await expect(pick("Bars").getByRole("radio")).toBeChecked();
  await expect(pick("Day").getByRole("radio")).toBeDisabled();
  await expect(page.getByText("is a snapshot of right now")).toBeVisible();

  // Back to volume as a table, with a filter.
  await page.getByLabel("Metric").selectOption("tickets_created");
  await pick("Table").click();
  await expect(preview().getByRole("table")).toBeVisible();
  await page.getByRole("button", { name: "Add filter" }).click();
  await page.getByRole("menuitem", { name: "Status" }).click();
  await page.getByRole("button", { name: /^Status: Any/ }).click();
  await page.getByRole("menuitemcheckbox", { name: "Resolved" }).click();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/status=resolved/);
  await expect(preview().getByRole("table").getByRole("rowheader", { name: "All tickets" })).toBeVisible();

  // Every setting is in the address, so a reload keeps the report.
  await page.reload();
  await expect(page.getByLabel("Metric")).toHaveValue("tickets_created");
  await expect(pick("Table").getByRole("radio")).toBeChecked();
  await expect(page.getByLabel("Split by field")).toHaveValue("priority");
  await expect(page.getByRole("button", { name: /^Status: Resolved/ })).toBeVisible();
});

test("saves and shares the report", async () => {
  await page.getByRole("button", { name: "Save report" }).click();
  const dialog = page.getByRole("dialog", { name: "Save report" });
  await dialog.getByLabel("Name").fill("Resolved by priority");
  await dialog.getByLabel("Description (optional)").fill("Weekly look at what we closed");
  await dialog.getByRole("checkbox", { name: /Share with everyone/ }).click();
  await dialog.getByRole("button", { name: "Save report" }).click();

  await expect(page).toHaveURL(/\/reports\/saved\/[0-9a-f-]{36}$/);
  reportUrl = new URL(page.url()).pathname;
  await expect(page.getByRole("heading", { name: "Resolved by priority", level: 1 })).toBeVisible();
  await expect(page.getByText("Shared with everyone")).toBeVisible();
  // It opens with the settings it was saved with.
  await expect(page.getByLabel("Split by field")).toHaveValue("priority");
  await expect(page.getByRole("button", { name: /^Status: Resolved/ })).toBeVisible();

  await page.getByRole("link", { name: "Saved reports" }).click();
  const shared = page.getByRole("region", { name: "Shared reports" });
  await expect(shared.getByRole("link", { name: /Resolved by priority/ })).toContainText("Weekly look at what we closed");
  await expect(shared.getByRole("link", { name: /Resolved by priority/ })).toContainText("table by priority · last 90 days · 1 filter");
});

test("saves a change only when something changed", async () => {
  await page.goto(reportUrl);
  const save = page.getByRole("button", { name: "Save changes" });
  await expect(save).toBeDisabled();
  await pick("Bars").click();
  await expect(page).toHaveURL(/chart=bar/);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByRole("status").filter({ hasText: 'Saved "Resolved by priority"' })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${reportUrl}$`));
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(pick("Bars").getByRole("radio")).toBeChecked();
});

test("pins reports to a new dashboard and arranges the tiles", async () => {
  await page.goto(reportUrl);
  await page.getByRole("button", { name: "Pin" }).click();
  await page.getByRole("menuitem", { name: "New dashboard" }).click();
  const dialog = page.getByRole("dialog", { name: "New dashboard" });
  await dialog.getByLabel("Name").fill("Weekly review");
  await dialog.getByRole("button", { name: "Make dashboard" }).click();
  await expect(page.getByRole("status").filter({ hasText: 'Pinned to "Weekly review"' })).toBeVisible();

  // A second report, pinned to the same dashboard from the menu.
  await page.goto("/reports/new?metric=first_response_median&chart=number&range=30d");
  await page.getByRole("button", { name: "Save report" }).click();
  await page.getByRole("dialog", { name: "Save report" }).getByLabel("Name").fill("First reply time");
  await page.getByRole("dialog", { name: "Save report" }).getByRole("button", { name: "Save report" }).click();
  await expect(page.getByRole("heading", { name: "First reply time", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Pin" }).click();
  await page.getByRole("menuitem", { name: "Weekly review" }).click();
  await expect(page.getByRole("status").filter({ hasText: 'Pinned to "Weekly review"' })).toBeVisible();

  await page.getByRole("link", { name: "Dashboards" }).click();
  await page.getByRole("region", { name: "Your dashboards" }).getByRole("link", { name: /Weekly review/ }).click();
  await expect(page.getByRole("heading", { name: "Weekly review", level: 1 })).toBeVisible();
  const tiles = page.locator("main section[aria-label]").filter({ has: page.getByRole("heading", { level: 2 }) });
  await expect(tiles).toHaveCount(2);
  await expect(tiles.nth(0)).toHaveAttribute("aria-label", "Resolved by priority");
  await expect(page.getByRole("region", { name: "First reply time" }).getByTestId("report-number")).toBeVisible();

  // Move the number first, and make it small.
  await page.getByRole("button", { name: "Tile options for First reply time" }).click();
  await page.getByRole("menuitem", { name: "Move earlier" }).click();
  await expect(tiles.nth(0)).toHaveAttribute("aria-label", "First reply time");
  await page.getByRole("button", { name: "Tile options for First reply time" }).click();
  await page.getByRole("menuitemradio", { name: "Small (a third)" }).click();
  await expect(page.getByRole("region", { name: "First reply time" })).toHaveClass(/lg:col-span-2/);
  await expect(page.getByRole("menu")).toHaveCount(0);

  // One date range for every tile.
  await page.getByLabel("Dates").selectOption("7d");
  await expect(page.getByRole("status").filter({ hasText: "Saved the dates" })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Dates")).toHaveValue("7d");
  // Seven days, today included: the tile names its range.
  await expect(page.getByRole("region", { name: "Resolved by priority" }).getByText(/^\w{3} \d{1,2} – \w{3} \d{1,2}, \d{4}$/)).toBeVisible();

  await page.getByRole("button", { name: "Tile options for Resolved by priority" }).click();
  await page.getByRole("menuitem", { name: "Take off the dashboard" }).click();
  await expect(tiles).toHaveCount(1);
});
