// Step 9b: fixes to the Reports page. Bars are drawn to scale (a bucket with
// 1 ticket gets a third of the bar of a bucket with 3), and the date range
// names the organisation's time zone, where report days start.
//
// Like step 9, it works on whatever tickets earlier specs left behind, so it
// checks proportions and labels rather than exact counts.

import { expect, test, type Page } from "@playwright/test";
import { ensureAdmin } from "./fixtures";

test.describe.configure({ mode: "serial" });

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await ensureAdmin(page);
});

test.afterAll(async () => {
  await page?.close();
});

test("draws backlog bars in proportion to their values", async () => {
  await page.goto("/reports");
  const items = page.getByRole("list", { name: "Open tickets by age" }).getByRole("listitem");
  await expect(items).toHaveCount(4);

  // Each row: its value, and the width of its bar (0 when there's no bar).
  const rows = await items.evaluateAll((lis) =>
    lis.map((li) => {
      const bar = li.querySelector<HTMLElement>("[data-testid=bar]");
      const value = Number(li.lastElementChild?.textContent?.replace(/,/g, ""));
      return { value, width: bar ? bar.getBoundingClientRect().width : 0, track: (bar?.parentElement ?? li).getBoundingClientRect().width };
    }),
  );
  const max = Math.max(...rows.map((r) => r.value));
  test.skip(max === 0, "No open tickets to draw");
  for (const r of rows) {
    // Within a pixel of exactly value / max of the shared track.
    expect(Math.abs(r.width - (r.value / max) * r.track)).toBeLessThanOrEqual(1);
  }
});

test("names the time zone the report days are in", async () => {
  await page.goto("/reports");
  // A fresh install uses UTC until an admin picks a time zone in Settings.
  await expect(page.getByText(/\d{4} – .+\d{4} \(.+\)/).first()).toBeVisible();
});

test("explains each headline number and compares it with the previous period", async () => {
  await page.goto("/reports?range=30d");
  await expect(page.getByText(/^Arrows compare with the previous 30 days, .+\.$/)).toBeVisible();

  // The "i" opens the plain-words definition; Escape closes it.
  await page.getByRole("button", { name: 'What "Reopen rate" means' }).click();
  const help = page.getByRole("dialog", { name: "Reopen rate" });
  await expect(help).toContainText("Of the tickets resolved in the date range, the share that were reopened afterwards.");
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();

  // Every tile says how it moved, or that there's nothing to compare.
  for (const id of ["stat-created", "stat-first-response", "stat-resolution", "stat-deflection", "stat-reopen", "stat-ai-cost"]) {
    await expect(page.getByTestId(id)).toContainText(/(Up|Down) \d+( ?%| pts?)|Same as the previous 30 days|Nothing to compare with the previous 30 days/);
  }
});

test("sorts the breakdown and links open counts to the inbox", async () => {
  await page.goto("/reports?groupBy=priority");
  const table = page.getByTestId("breakdown-table");
  const open = table.getByRole("columnheader", { name: "Open" });
  await open.getByRole("button").click();
  await expect(open).toHaveAttribute("aria-sort", "descending");
  const counts = async () => (await table.locator("tbody tr td:nth-child(3)").allTextContents()).map(Number);
  const desc = await counts();
  expect(desc).toEqual([...desc].sort((a, b) => b - a));
  await open.getByRole("button").click();
  await expect(open).toHaveAttribute("aria-sort", "ascending");
  const asc = await counts();
  expect(asc).toEqual([...desc].sort((a, b) => a - b));

  // A non-zero Open count goes to those tickets in the inbox.
  const link = table.getByRole("link", { name: /open: .+ in the inbox$/ }).first();
  test.skip((await link.count()) === 0, "No open tickets to link to");
  const href = await link.getAttribute("href");
  expect(href).toMatch(/^\/tickets\?view=open&priority=(urgent|high|normal|low)$/);
  await link.click();
  await expect(page).toHaveURL(href!);
});

test("folds the field filters away on a phone", async ({ browser }) => {
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await ensureAdmin(phone);
  await phone.goto("/reports");
  const toggle = phone.getByRole("button", { name: "Filters", exact: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(phone.getByLabel("Priority")).toBeHidden();
  await toggle.click();
  await phone.getByLabel("Priority").selectOption("urgent");
  await expect(phone).toHaveURL(/priority=urgent/);
  // With a filter set it starts open, and says how many are set.
  await expect(phone.getByRole("button", { name: "Filters (1)" })).toHaveAttribute("aria-expanded", "true");
  await phone.close();
});

test("switches Volume between days and weeks, and keeps the choice in the URL", async () => {
  await page.goto("/reports?range=30d");
  const toggle = page.getByRole("group", { name: "Count per" });
  await expect(toggle.getByRole("link", { name: "Day" })).toHaveAttribute("aria-current", "true");
  await toggle.getByRole("link", { name: "Week" }).click();
  await expect(page).toHaveURL(/over=week/);
  await expect(page.getByRole("img", { name: /Tickets created and resolved per week/ })).toBeVisible();
  await expect(toggle.getByRole("link", { name: "Week" })).toHaveAttribute("aria-current", "true");
  // The CSV and a regrouping keep it.
  await expect(page.getByRole("link", { name: "Export volume as CSV" })).toHaveAttribute("href", /over=week/);
  await page.getByLabel("Group by").selectOption("priority");
  await expect(page).toHaveURL(/groupBy=priority/);
  await expect(page).toHaveURL(/over=week/);
});

test("names the oldest open ticket and links to it", async () => {
  await page.goto("/reports");
  const oldest = page.getByTestId("oldest-open");
  // Wait for the card's numbers, then skip only if nothing is open.
  await expect(page.getByRole("list", { name: "Open tickets by age" })).toBeVisible();
  test.skip((await oldest.count()) === 0, "No open tickets");
  await expect(oldest).toHaveText(/^Oldest open ticket: [\d.]+[smhd] #\d+$/);
  const link = oldest.getByRole("link");
  const href = await link.getAttribute("href");
  expect(href).toMatch(/^\/tickets\/\d+$/);
  await link.click();
  await expect(page).toHaveURL(href!);
});
