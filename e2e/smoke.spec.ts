// The first checks every install must pass: a fresh helpdesk opens /setup,
// and signed-in pages send signed-out visitors to sign in.

import { expect, test } from "@playwright/test";

test("a fresh install sends visitors to setup", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

test("signed-out visitors to the inbox get a real redirect to sign in", async ({ request }) => {
  const response = await request.get("/tickets", { maxRedirects: 0 });
  expect(response.status()).toBe(307);
  expect(response.headers()["location"]).toContain("/login?next=%2Ftickets");
});

test("health reports a ready database", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.ok()).toBe(true);
  expect(await response.json()).toMatchObject({ ok: true, database: "ready" });
});
