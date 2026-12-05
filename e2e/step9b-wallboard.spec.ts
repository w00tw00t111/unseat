// Step 9b: TV wallboards. An admin makes a board and gets its secret link
// once; the link opens without signing in and shows totals only; a lost
// connection keeps the numbers up marked "Stale since"; a new link stops the
// old one; turning it off stops it too. Signed-in staff see /reports/live.
// What the link's actor may read, and the exact counts, are covered by
// lib/services/wallboards.db.test.ts.

import { expect, test, type Browser, type Page } from "@playwright/test";
import { ensureAdmin } from "./fixtures";

test.describe.configure({ mode: "serial" });

let admin: Page;
let tvLink = "";
const NAME = `Hall TV ${Date.now().toString(36)}`;

test.beforeAll(async ({ browser }) => {
  admin = await browser.newPage();
  await ensureAdmin(admin);
});

test.afterAll(async () => {
  await admin?.close();
});

/** A TV: a browser with no session at all. */
async function openTv(browser: Browser, link: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(link);
  return { page, close: () => context.close() };
}

const row = () => admin.getByRole("listitem", { name: NAME });
const rowAction = async (name: string) => {
  await row().getByRole("button", { name: `Actions for ${NAME}` }).click();
  await admin.getByRole("menuitem", { name }).click();
};
const nudge = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

test("an admin makes a wallboard and gets its link once", async () => {
  await admin.goto("/reports");
  await admin.getByRole("navigation", { name: "Reports" }).getByRole("link", { name: "Wallboards" }).click();
  await expect(admin).toHaveURL(/\/reports\/wallboards$/);
  await admin.getByRole("button", { name: "New wallboard" }).click();
  const dialog = admin.getByRole("dialog", { name: "New wallboard" });
  await dialog.getByLabel("Name").fill(NAME);
  // Show five numbers: drop three of the eight defaults.
  for (const label of ["First reply today", "SLA due soon", "Open by priority"]) await dialog.getByRole("checkbox", { name: new RegExp(`^${label}`) }).click();
  await dialog.getByLabel("Refresh").selectOption("30");
  await dialog.getByRole("button", { name: "Make wallboard" }).click();

  const linkDialog = admin.getByRole("dialog", { name: `The link for "${NAME}"` });
  await expect(linkDialog).toBeVisible();
  tvLink = await linkDialog.getByLabel("Wallboard link").inputValue();
  expect(tvLink).toMatch(/\/wall\/uw_[A-Za-z0-9_-]{32}$/);
  await linkDialog.getByRole("button", { name: "Done" }).click();

  // Afterwards only the start of the link is shown.
  await expect(row()).toContainText("On");
  await expect(row()).toContainText(`${tvLink.split("/wall/")[1].slice(0, 7)}…`);
  await expect(row()).not.toContainText(tvLink.split("/wall/")[1]);
  await expect(row()).toContainText("every 30 seconds");
});

test("the link opens on a TV without signing in, totals only", async ({ browser }) => {
  const tv = await openTv(browser, tvLink);
  await expect(tv.page).toHaveURL(tvLink);
  await expect(tv.page.getByRole("heading", { name: NAME, level: 1 })).toBeVisible();
  const tiles = tv.page.getByRole("list", { name: "Live numbers" }).getByRole("listitem");
  await expect(tiles).toHaveCount(5);
  await expect(tiles.nth(0)).toHaveAttribute("data-kind", "open_now");
  await expect(tiles.nth(0).getByTestId("tile-value")).toHaveText(/^\d[\d,]*$/);
  await expect(tv.page.getByText(/^Updated \d\d:\d\d$/)).toBeVisible();

  // The JSON it polls is never cached and holds no ticket details.
  const res = await tv.page.request.get(tvLink.replace("/wall/", "/api/wall/"));
  expect(res.status()).toBe(200);
  expect(res.headers()["cache-control"]).toBe("no-store");
  const body = await res.json();
  expect(Object.keys(body).sort()).toEqual(["generatedAt", "name", "refreshSeconds", "tiles", "timeZone"]);
  expect(body.tiles.map((t: { kind: string }) => t.kind)).toEqual(["open_now", "unassigned", "new_today", "resolved_today", "sla_breached"]);
  await tv.close();
});

test("a lost connection keeps the numbers up, marked stale", async ({ browser }) => {
  const tv = await openTv(browser, tvLink);
  const open = tv.page.locator('[data-kind="open_now"]').getByTestId("tile-value");
  await expect(open).toBeVisible();
  const before = await open.textContent();
  await expect(tv.page.locator("[data-live=on]")).toBeAttached();

  await tv.page.route("**/api/wall/**", (route) => route.abort());
  await nudge(tv.page);
  await expect(tv.page.getByTestId("stale")).toHaveText(/^Stale since \d\d:\d\d$/);
  await expect(open).toHaveText(before!);

  // Back online: the next refresh clears it.
  await tv.page.unroute("**/api/wall/**");
  await nudge(tv.page);
  await expect(tv.page.getByText(/^Updated \d\d:\d\d$/)).toBeVisible();
  await expect(tv.page.getByTestId("stale")).toHaveCount(0);
  await tv.close();
});

test("a new link stops the old one, and turning it off stops the new one", async ({ browser }) => {
  // A TV still showing the old link.
  const oldTv = await openTv(browser, tvLink);
  await expect(oldTv.page.locator("[data-live=on]")).toBeAttached();

  await rowAction("Make a new link");
  await admin.getByRole("dialog", { name: `Make a new link for "${NAME}"?` }).getByRole("button", { name: "Make new link" }).click();
  const linkDialog = admin.getByRole("dialog", { name: `The link for "${NAME}"` });
  const newLink = await linkDialog.getByLabel("Wallboard link").inputValue();
  expect(newLink).not.toBe(tvLink);
  await linkDialog.getByRole("button", { name: "Done" }).click();

  // The old screen says so at its next refresh, and the old link no longer opens.
  await nudge(oldTv.page);
  await expect(oldTv.page.getByRole("alert").filter({ hasText: "This wallboard link has been turned off." })).toBeVisible();
  expect((await oldTv.page.request.get(tvLink.replace("/wall/", "/api/wall/"))).status()).toBe(404);
  await oldTv.page.goto(tvLink);
  await expect(oldTv.page.getByRole("heading", { name: "This wallboard link doesn't work" })).toBeVisible();
  await oldTv.close();

  const tv = await openTv(browser, newLink);
  await expect(tv.page.getByRole("heading", { name: NAME, level: 1 })).toBeVisible();
  await rowAction("Turn the link off");
  await expect(admin.getByRole("status").filter({ hasText: "Turned the link off" })).toBeVisible();
  await expect(row()).toContainText("Turned off");
  expect((await tv.page.request.get(newLink.replace("/wall/", "/api/wall/"))).status()).toBe(404);
  await tv.close();

  await rowAction("Delete");
  await admin.getByRole("dialog", { name: `Delete "${NAME}"?` }).getByRole("button", { name: "Delete wallboard" }).click();
  await expect(row()).toHaveCount(0);
});

test("signed-in staff see every number live", async () => {
  await admin.goto("/reports");
  await admin.getByRole("navigation", { name: "Reports" }).getByRole("link", { name: "Live" }).click();
  await expect(admin).toHaveURL(/\/reports\/live$/);
  await expect(admin.getByRole("heading", { name: "Live", level: 1 })).toBeVisible();
  // The tiles themselves, not the priority rows inside one of them.
  const tiles = admin.locator('[aria-label="Live numbers"] > li');
  await expect(tiles).toHaveCount(10);
  await expect(tiles.first()).toHaveAttribute("data-kind", "open_now");
  await expect(admin.locator('[data-kind="open_by_priority"]').getByRole("listitem")).toHaveCount(4);
});
