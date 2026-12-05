// Step 12: the public landing page at /.
//
// Who sees what at "/" is decided by the proxy with a real HTTP response:
// signed-out visitors (and anyone with a stale cookie) get the landing page
// with a 200, signed-in agents and admins get a 307 to /tickets. The page's
// main links must work: the deploy button opens Vercel's clone flow for this
// repo, and "Sign in" leads to the sign-in form.

import { expect, test } from "@playwright/test";
import { deployButtonUrl } from "../lib/deploy/deploy-button";
import { ensureAdmin } from "./fixtures";

test.beforeAll(async ({ browser }) => {
  // The landing page only shows once the helpdesk exists (before that, / is
  // the setup wizard; smoke.spec.ts checks that case).
  const page = await browser.newPage();
  await ensureAdmin(page);
  await page.close();
});

test("signed-out visitors get the landing page with a 200, no redirect", async ({ playwright, baseURL }) => {
  const visitor = await playwright.request.newContext({ baseURL });
  const response = await visitor.get("/", { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  expect(await response.text()).toContain("Open-source helpdesk for IT teams");
  await visitor.dispose();
});

test("a stale session cookie still gets the landing page, not a bounce to sign in", async ({ playwright, baseURL }) => {
  const visitor = await playwright.request.newContext({
    baseURL,
    extraHTTPHeaders: { cookie: "better-auth.session_token=expired.not-a-real-session" },
  });
  const response = await visitor.get("/", { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  await visitor.dispose();
});

test("signed-in staff go straight to the inbox", async ({ page }) => {
  await ensureAdmin(page);
  const response = await page.request.get("/", { maxRedirects: 0 });
  expect(response.status()).toBe(307);
  expect(new URL(response.headers()["location"], "http://x").pathname).toBe("/tickets");
});

test("the page says what Unseat is and its links work", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/");

  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Open-source helpdesk for IT teams, \$0\s*per\s*seat/);
  await expect(page.getByRole("heading", { name: "How a ticket moves through Unseat" })).toBeVisible();

  // Every "Deploy to Vercel" button (bar, hero, close) opens the same clone URL.
  const deployLinks = page.getByRole("link", { name: "Deploy to Vercel" });
  expect(await deployLinks.count()).toBeGreaterThanOrEqual(2);
  for (const href of await deployLinks.evaluateAll((links) => links.map((a) => a.getAttribute("href")))) {
    expect(href).toBe(deployButtonUrl());
  }

  // The real screenshots load (the light set, since the browser asks for light).
  const hero = page.getByRole("img", { name: /A ticket in Unseat/ }).first();
  await expect(hero).toBeVisible();
  await expect.poll(() => hero.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  expect(await hero.getAttribute("src")).toContain("-light-");

  // An answer in the questions opens without any script.
  const question = page.getByText("Does it work without an AI key?");
  await question.click();
  await expect(page.getByText(/Without a key Unseat is a plain helpdesk/)).toBeVisible();

  await page.getByRole("banner").getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await context.close();
});

test("dark mode swaps in the dark screenshots", async ({ browser }) => {
  const context = await browser.newContext({ colorScheme: "dark" });
  const page = await context.newPage();
  await page.goto("/");
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  const visible = page.getByRole("img", { name: /A ticket in Unseat/ }).locator("visible=true");
  await expect(visible).toHaveCount(1);
  expect(await visible.getAttribute("src")).toContain("-dark-");
  await context.close();
});
