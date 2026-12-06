// Step 9: the Reports page. The headline numbers render (including the share
// resolved by the AI), the breakdown groups by a custom field, filters live
// in the URL, and every report downloads as CSV only for signed-in staff.
//
// Works on a fresh install with the sample data and after other specs have
// added tickets, so it checks shapes and labels rather than exact counts
// (lib/services/reports.db.test.ts checks the exact numbers).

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

test("shows the headline numbers, volume chart and backlog", async () => {
  await page.goto("/reports");
  await expect(page.getByRole("heading", { name: "Reports", level: 1 })).toBeVisible();

  await expect(page.getByTestId("stat-created")).toContainText(/Tickets created\s*\d+/);
  // The sample data includes a ticket the AI answered and resolved on its own.
  await expect(page.getByTestId("stat-deflection")).toContainText(/Resolved by AI\s*\d+%/);
  await expect(page.getByTestId("stat-first-response")).toContainText("First response, median");
  await expect(page.getByTestId("stat-sla-first-response")).toBeVisible();

  await expect(page.getByRole("img", { name: /Tickets created and resolved per day/ })).toBeVisible();
  await page.getByText("Show as table").click();
  await expect(page.getByRole("columnheader", { name: "Created" }).first()).toBeVisible();

  const backlog = page.getByRole("list", { name: "Open tickets by age" });
  await expect(backlog.getByRole("listitem")).toHaveCount(4);
});

test("groups the breakdown by a custom field and keeps filters in the URL", async () => {
  await page.goto("/reports");
  await page.getByLabel("Group by").selectOption({ label: "Device type" });
  await expect(page).toHaveURL(/groupBy=custom\.device_type/);
  const table = page.getByTestId("breakdown-table");
  await expect(table.getByRole("columnheader", { name: "Device type" })).toBeVisible();
  await expect(table.getByRole("rowheader", { name: "Laptop" })).toBeVisible();

  // A field filter narrows every report and survives a regrouping.
  await page.getByLabel("Priority").selectOption("urgent");
  await expect(page).toHaveURL(/priority=urgent/);
  await page.getByLabel("Group by").selectOption({ label: "Priority" });
  await expect(page).toHaveURL(/priority=urgent.*groupBy=priority|groupBy=priority.*priority=urgent/);
  await expect(page.getByTestId("breakdown-table").getByRole("rowheader")).toHaveText(["Urgent"]);

  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(page).not.toHaveURL(/priority=urgent/);
});

test("exports any report as CSV with the on-screen filters", async () => {
  await page.goto("/reports?range=7d&groupBy=custom.device_type");
  const href = await page.getByRole("link", { name: "Export breakdown as CSV" }).getAttribute("href");
  expect(href).toContain("report=breakdown");
  expect(href).toContain("groupBy=custom.device_type");

  const res = await page.request.get(href!);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("text/csv");
  expect(res.headers()["content-disposition"]).toMatch(/attachment; filename="unseat-breakdown-.*\.csv"/);
  const csv = await res.text();
  expect(csv.split("\r\n")[0]).toBe(
    "Device type,created,open_now,resolved,ai_resolved,first_response_median_hours,resolution_median_hours,sla_first_response_rate,sla_resolution_rate,sla_breaches,merged,split",
  );

  for (const report of ["overview", "volume", "backlog", "workload", "ai-cost"]) {
    const r = await page.request.get(`/reports/export?report=${report}&range=30d`);
    expect(r.status(), report).toBe(200);
  }
  expect((await page.request.get("/reports/export?report=nope")).status()).toBe(400);
});

test("refuses CSV exports to anyone signed out", async ({ browser }) => {
  const context = await browser.newContext();
  const res = await context.request.get("/reports/export?report=overview", { maxRedirects: 0 });
  // The signed-in area sends visitors to /login before the route runs; the
  // route itself answers 401 if it's ever reached without a session.
  expect([307, 401]).toContain(res.status());
  if (res.status() === 307) expect(res.headers().location).toContain("/login");
  expect(res.headers()["content-type"] ?? "").not.toContain("text/csv");
  await context.close();
});
