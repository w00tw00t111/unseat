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
