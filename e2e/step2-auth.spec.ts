// Step 2: sign-in and roles, end to end.
//
// Specs share one helpdesk (one database, in file order), so `ensureAdmin`
// (e2e/fixtures.ts) creates it only when it doesn't exist yet and otherwise
// just signs in. Email goes to the capture outbox
// (OUTBOX in e2e/fixtures.ts, see e2e/serve.mjs), which is how the magic link is read.

import { expect, test } from "@playwright/test";
import { readOutbox } from "@/lib/adapters/email/capture";
import { ADMIN, OUTBOX, ensureAdmin, signIn } from "./fixtures";

const AGENT = { name: "Ben Agent", email: "ben@acme-robotics.example" };
const CUSTOMER = "customer@example.com";

// Tests in this file build on each other (the admin invites the agent, ...).
test.describe.configure({ mode: "serial" });

/** Newest captured email to `to` sent after `since`, whose text matches `pattern`. */
async function findEmail(to: string, since: number, pattern: RegExp) {
  const emails = await readOutbox(OUTBOX);
  return emails
    .filter((e) => Date.parse(e.sentAt) >= since)
    .filter((e) => e.to.some((r) => r.address.toLowerCase() === to))
    .filter((e) => pattern.test(e.text))
    .at(-1);
}

const MAGIC_LINK = /https?:\/\/\S+\/api\/auth\/magic-link\/verify\S+/;

test("setup creates the first admin, and /setup closes afterwards", async ({ page }) => {
  await ensureAdmin(page);
  // The AI step is optional: saving "No AI" moves on to the next step below.
  await page.goto("/setup/next");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page).toHaveURL(/\/setup\/next#background-jobs$/);
  await expect(page.getByRole("heading", { name: "Background jobs and status" })).toBeInViewport();

  // Once an admin exists, /setup is gone for good.
  await page.goto("/setup");
  await expect(page).not.toHaveURL(/\/setup/);
});

test("sign out, then a wrong password is refused and the right one works", async ({ browser }) => {
  // A browser of its own, signed in by password: signing out ends only this
  // session, so the admin session the other specs share (fixtures.ts) survives.
  const page = await (await browser.newContext()).newPage();
  await signIn(page, ADMIN.email, ADMIN.password);
  await expect(page).toHaveURL(/\/tickets/);
  await page.goto("/tickets");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);

  // Signed out means signed out: the inbox redirects again.
  await page.goto("/tickets");
  await expect(page).toHaveURL(/\/login\?next=%2Ftickets/);

  await page.getByLabel("Email").fill(ADMIN.email);
  await page.getByLabel("Password").fill("not-the-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("That email and password don't match.")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);

  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  // Back where the redirect said they were going.
  await expect(page).toHaveURL(/\/tickets$/);
  await page.context().close();
});

test("an invited agent signs in with a one-time link from email", async ({ page, browser }) => {
  await ensureAdmin(page);
  await page.goto("/settings/users");
  const agentRow = page.getByText(AGENT.email, { exact: true });
  if (!(await agentRow.isVisible())) {
    await page.getByLabel("Name").fill(AGENT.name);
    await page.getByLabel("Email").fill(AGENT.email);
    await page.getByRole("button", { name: "Invite teammate" }).click();
    await expect(agentRow).toBeVisible();
  }

  // The agent, in a separate signed-out browser, asks for a link.
  const agent = await (await browser.newContext()).newPage();
  const since = Date.now();
  await agent.goto("/login");
  await agent.getByLabel("Email").fill(AGENT.email);
  await agent.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(agent.getByRole("heading", { name: "Check your email" })).toBeVisible();

  let email: Awaited<ReturnType<typeof findEmail>>;
  await expect.poll(async () => (email = await findEmail(AGENT.email, since, MAGIC_LINK)) !== undefined).toBe(true);
  const link = email!.text.match(MAGIC_LINK)![0];

  await agent.goto(link);
  await expect(agent).toHaveURL(/\/tickets/);
  // Agents work tickets but never see admin settings.
  await expect(agent.getByRole("link", { name: "Settings" })).toHaveCount(0);

  // The link works once.
  const again = await (await browser.newContext()).newPage();
  await again.goto(link);
  await expect(again).toHaveURL(/\/login/);
  await expect(again.getByText(/link/i).first()).toBeVisible();
  await agent.context().close();
  await again.context().close();
});

test("a requester (someone who only emails support) can't sign in", async ({ page, request }) => {
  // An email from an unknown sender creates a requester with no credentials.
  const inbound = await request.post("/api/dev/inbound", {
    data: { from: CUSTOMER, subject: "Robot arm won't power on", text: "It stopped working this morning." },
  });
  expect(inbound.ok()).toBe(true);

  // Same answer as for staff, so the form never reveals who has an account...
  const since = Date.now();
  await page.goto("/login");
  await page.getByLabel("Email").fill(CUSTOMER);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();

  // ...but no sign-in link is sent. To check "nothing arrived" without a fixed
  // wait, ask for the agent's link next: once that email is in the outbox,
  // anything sent for the earlier request would be there too.
  await page.getByRole("button", { name: "Use another email" }).click();
  await page.getByLabel("Email").fill(AGENT.email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect.poll(async () => (await findEmail(AGENT.email, since, MAGIC_LINK)) !== undefined).toBe(true);
  expect(await findEmail(CUSTOMER, since, MAGIC_LINK)).toBeUndefined();

  // No password either, and the app stays closed.
  await signIn(page, CUSTOMER, "any-password-at-all");
  await expect(page.getByText("That email and password don't match.")).toBeVisible();
  await page.goto("/tickets");
  await expect(page).toHaveURL(/\/login/);
});

test("a client can't choose the IP address sign-in limits are counted against", async ({ playwright, baseURL }) => {
  // A fresh API client, so this sign-in has its own cookies.
  const api = await playwright.request.newContext({ baseURL });
  try {
    // Forge both our internal header and X-Forwarded-For. This server has no
    // TRUSTED_PROXIES, so proxy.ts must drop both.
    const signedIn = await api.post("/api/auth/sign-in/email", {
      headers: { "x-unseat-client-ip": "203.0.113.66", "x-forwarded-for": "203.0.113.7", origin: baseURL! },
      data: { email: ADMIN.email, password: ADMIN.password },
    });
    expect(signedIn.ok()).toBe(true);

    // Better Auth records the address it used on the new session.
    const session = (await (await api.get("/api/auth/get-session")).json()) as { session: { ipAddress?: string | null } };
    expect(session.session).toBeTruthy();
    expect(session.session.ipAddress ?? "").not.toBe("203.0.113.66");
    expect(session.session.ipAddress ?? "").not.toBe("203.0.113.7");
  } finally {
    await api.dispose();
  }
});
