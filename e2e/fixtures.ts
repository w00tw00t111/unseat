// Shared by every spec. All specs run against one helpdesk (one database, in
// file order), so they must agree on who the first admin is, and creating
// the helpdesk must be safe to call from any spec, first or not.

import path from "node:path";
import { expect, type Page } from "@playwright/test";

/** Where the server under test writes email (matches e2e/serve.mjs). */
export const OUTBOX = path.resolve(`.data/e2e-${process.env.E2E_PORT || 3100}/outbox`);

export const ORG = { name: "Acme Robotics", supportAddress: "help@acme-robotics.example" };
export const ADMIN = { name: "Ada Admin", email: "ada@acme-robotics.example", password: "correct-horse-battery" };

export async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

/**
 * Creates the helpdesk (with the sample data) the first time; on every later
 * call just makes sure the admin is signed in. Starts at "/", which answers
 * with a real redirect to /setup, /login or /tickets, so the page we land on
 * is final (a page-level redirect on /setup would stream in later).
 */
export async function ensureAdmin(page: Page) {
  await page.goto("/");
  await page.waitForURL(/\/(setup|login|tickets)/);
  const where = new URL(page.url()).pathname;
  if (where === "/setup") {
    await page.getByLabel("Organisation name").fill(ORG.name);
    await page.getByLabel("Support email address").fill(ORG.supportAddress);
    await page.getByLabel("Your name").fill(ADMIN.name);
    await page.getByLabel("Your email").fill(ADMIN.email);
    await page.getByLabel("Password").fill(ADMIN.password);
    await expect(page.getByRole("checkbox", { name: /sample/i })).toBeChecked();
    await page.getByRole("button", { name: "Create helpdesk" }).click();
    await expect(page).toHaveURL(/\/setup\/next$/, { timeout: 60_000 });
    return;
  }
  if (where === "/login") {
    await signIn(page, ADMIN.email, ADMIN.password);
    await expect(page).toHaveURL(/\/tickets/);
  }
}
