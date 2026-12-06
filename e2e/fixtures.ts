// Shared by every spec. All specs run against one helpdesk (one database, in
// file order), so they must agree on who the first admin is, and creating
// the helpdesk must be safe to call from any spec, first or not.

import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { expect, type BrowserContext, type Page } from "@playwright/test";
import postgres from "postgres";

/** Where the server under test writes email (matches e2e/serve.mjs). */
export const OUTBOX = path.resolve(`.data/e2e-${process.env.E2E_PORT || 3100}/outbox`);

export const ORG = { name: "Acme Robotics", supportAddress: "help@acme-robotics.example" };
export const ADMIN = { name: "Ada Admin", email: "ada@acme-robotics.example", password: "correct-horse-battery" };

// The app's own database for this run (e2e/serve.mjs names it after the port).
// Opened on first use; idle_timeout lets the worker exit without an end() call.
let appDb: postgres.Sql | null = null;
function db(): postgres.Sql {
  if (!appDb) {
    const url = new URL(process.env.E2E_DATABASE_URL!);
    url.pathname = `/unseat_e2e_${process.env.E2E_PORT || 3100}`;
    appDb = postgres(url.toString(), { max: 1, idle_timeout: 1, onnotice: () => {} });
  }
  return appDb;
}

/**
 * Starts the sign-in rate limits on a fresh window. The limits themselves are
 * unchanged (10 password and 5 link sign-ins a minute per address), but every
 * spec signs in from the same address, 127.0.0.1, so without this a sign-in
 * would inherit the attempts of whichever specs ran in the last minute, and
 * pass or fail depending on file order. This is test-data isolation, like
 * giving each spec its own users.
 */
export async function resetSignInLimits() {
  await db()`delete from auth_rate_limits where key like '%/sign-in/%'`;
}

export async function signIn(page: Page, email: string, password: string) {
  await resetSignInLimits();
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

// The admin's signed-in browser state, saved after the first sign-in.
// Each test gets a fresh browser, and signing in through the form every time
// trips the sign-in rate limit (10 a minute) with this many specs. Lives in
// the run's data folder, which e2e/serve.mjs wipes at the start of each run.
const ADMIN_STATE = path.join(path.dirname(OUTBOX), "admin-state.json");

async function saveAdminState(page: Page) {
  await mkdir(path.dirname(ADMIN_STATE), { recursive: true });
  await page.context().storageState({ path: ADMIN_STATE });
}

/** Adds the saved admin cookies, if any, and reports whether they still work. */
async function restoreAdminState(page: Page): Promise<boolean> {
  let state: { cookies: Parameters<BrowserContext["addCookies"]>[0] };
  try {
    state = JSON.parse(await readFile(ADMIN_STATE, "utf8"));
  } catch {
    return false;
  }
  await page.context().addCookies(state.cookies);
  // Ask the auth API rather than loading /tickets: the proxy only checks that
  // a cookie exists, so a signed-out cookie would still render a 200 that
  // redirects to /login later in the stream.
  const session = await page.request.get("/api/auth/get-session");
  if (session.ok() && (await session.json()) !== null) return true;
  await page.context().clearCookies();
  return false;
}

/**
 * Creates the helpdesk (with the sample data) the first time; on every later
 * call just makes sure the admin is signed in.
 *
 * Starts at /login, which sends a fresh install on to /setup. It doesn't
 * trust the URL right after goto (a page-level redirect can stream in
 * later); it waits for whichever form shows up and acts on that, so it never
 * types into the setup form thinking it's the sign-in form.
 */
export async function ensureAdmin(page: Page) {
  if (await restoreAdminState(page)) return;

  await page.goto("/login");
  const createHelpdesk = page.getByRole("button", { name: "Create helpdesk" });
  const signInButton = page.getByRole("button", { name: "Sign in", exact: true });
  await expect(createHelpdesk.or(signInButton)).toBeVisible({ timeout: 30_000 });

  if (await createHelpdesk.isVisible()) {
    await expect(page).toHaveURL(/\/setup$/);
    await page.getByLabel("Organisation name").fill(ORG.name);
    await page.getByLabel("Support email address").fill(ORG.supportAddress);
    await page.getByLabel("Your name").fill(ADMIN.name);
    await page.getByLabel("Your email").fill(ADMIN.email);
    await page.getByLabel("Password").fill(ADMIN.password);
    await expect(page.getByRole("checkbox", { name: /sample/i })).toBeChecked();
    await page.getByRole("button", { name: "Create helpdesk" }).click();
    await expect(page).toHaveURL(/\/setup\/next$/, { timeout: 60_000 });
    await saveAdminState(page);
    return;
  }
  // The helpdesk exists and we're signed out: we're on the sign-in form.
  await resetSignInLimits();
  await page.getByLabel("Email").fill(ADMIN.email);
  await page.getByLabel("Password").fill(ADMIN.password);
  await signInButton.click();
  await expect(page).toHaveURL(/\/tickets/);
  await saveAdminState(page);
}
