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

test("the background sweep refuses callers without the cron secret", async ({ request }) => {
  const response = await request.post("/api/internal/sweep", { headers: { authorization: "Bearer wrong" } });
  expect(response.status()).toBe(401);
});

test("the background sweep runs SLA checks, runbook checks, pending jobs and the reporting view check, and is safe to repeat", async ({ request }) => {
  // e2e/serve.mjs starts the server with this test-only secret.
  const headers = { authorization: "Bearer e2e-only-cron-secret" };
  for (const attempt of [1, 2]) {
    const response = await request.post("/api/internal/sweep", { headers });
    expect(response.status(), `sweep ${attempt}`).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ ok: true, ran: ["sla", "runbooks", "jobs", "attachments", "presence", "reporting"] });
    expect(body.sla).toMatchObject({ checked: expect.any(Number), breached: expect.any(Number) });
    expect(body.runbooks).toMatchObject({ overdue: expect.any(Number), linksSent: expect.any(Number) });
    // The reporting views are checked every time; the second run finds nothing to rebuild.
    expect(body.reporting).toMatchObject({ ownerOk: true, rebuilt: expect.any(Boolean) });
    if (attempt === 2) expect(body.reporting).toMatchObject({ rebuilt: false, reason: null });
  }
});
