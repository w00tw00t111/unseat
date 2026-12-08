// Presence on a ticket: who else has it open, and who is writing.
// - The admin and an agent open the same ticket: each sees the other's eye
//   turn blue with a count, and the popover names them.
// - The agent starts a reply: the admin's eye turns amber ("Kim Agent is
//   replying"), and once the admin types too, a line under their box says so.
// - The agent sends: the admin sees "Kim Agent replied just now" above the
//   box, Send asks first, and "Show it" loads the reply and keeps the draft.
// - The agent leaves: the admin's eye goes back to grey.
// serve.mjs beats every second here (PRESENCE_INTERVAL_MS), so nothing sleeps.

import { expect, test, type Browser, type Page } from "@playwright/test";
import { ORG, ensureAdmin, signIn } from "./fixtures";

test.describe.configure({ mode: "serial" });

const RUN = Date.now();
const AGENT = { name: "Kim Agent", email: `kim.presence.${RUN}@acme-robotics.example` };
const PASSWORD = "correct-horse-presence";
const REQUESTER = { name: "Noor Haddad", address: "noor.haddad@northwind-labs.example" };

async function newTicket(page: Page, subject: string): Promise<number> {
  const response = await page.request.post("/api/dev/inbound", {
    data: { from: REQUESTER, to: ORG.supportAddress, subject, text: "The meeting room screen stays black." },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { ticketNumber: number }).ticketNumber;
}

/** Invite the agent with a temporary password and sign them in, in their own browser. */
async function agentPage(admin: Page, browser: Browser): Promise<Page> {
  await admin.goto("/settings/users");
  await admin.getByLabel("Name").fill(AGENT.name);
  await admin.getByLabel("Email").fill(AGENT.email);
  await admin.getByLabel("Temporary password (optional)").fill(PASSWORD);
  await admin.getByRole("button", { name: "Invite teammate" }).click();
  await expect(admin.getByText(AGENT.email, { exact: true })).toBeVisible();
  // Password, not the emailed link: links share a 5-a-minute limit (D187).
  const agent = await (await browser.newContext()).newPage();
  await signIn(agent, AGENT.email, PASSWORD);
  await expect(agent).toHaveURL(/\/tickets/);
  return agent;
}

/** The eye next to the ticket number, once its first beat has landed. */
const eye = (page: Page) => page.locator("[data-presence='live']");

test("two people on one ticket see each other, and a reply in between is caught before sending", async ({ page: admin, browser }) => {
  await admin.setViewportSize({ width: 1280, height: 900 });
  await ensureAdmin(admin);
  const agent = await agentPage(admin, browser);
  const number = await newTicket(admin, `Meeting room screen ${RUN}`);

  // Alone: a grey eye with no count.
  await admin.goto(`/tickets/${number}`);
  await expect(eye(admin)).toHaveAttribute("data-tone", "alone");
  await expect(eye(admin)).toHaveAccessibleName("Only you have this ticket open");

  // The agent opens it too: both eyes turn blue with "1".
  await agent.goto(`/tickets/${number}`);
  await expect(eye(agent)).toHaveAttribute("data-tone", "viewing");
  await expect(eye(agent)).toHaveText("1");
  await expect(eye(agent)).toHaveAccessibleName("Ada Admin is viewing.");
  await expect(eye(admin)).toHaveAttribute("data-tone", "viewing");
  await eye(admin).click();
  const popover = admin.getByRole("dialog", { name: "On this ticket now" });
  await expect(popover).toContainText("Kim Agent");
  await expect(popover).toContainText("viewing · just now");
  await admin.keyboard.press("Escape");

  // The agent starts writing a reply: the admin's eye turns amber and names them.
  await agent.getByRole("textbox", { name: `Reply to ${REQUESTER.name}` }).fill("Try the HDMI input button on the remote.");
  await expect(eye(admin)).toHaveAttribute("data-tone", "writing");
  await expect(eye(admin)).toHaveText("Kim Agent is replying");

  // The admin starts writing as well: a line under their box says Kim is writing too.
  const adminBox = admin.getByRole("textbox", { name: `Reply to ${REQUESTER.name}` });
  await adminBox.fill("I'll send someone up with a cable.");
  await expect(admin.getByText("Kim Agent is writing a reply too")).toBeVisible();
  await expect(eye(agent)).toHaveText("Ada Admin is replying");

  // The agent sends first.
  await agent.getByRole("button", { name: "Send reply" }).click();
  await expect(agent.getByRole("status").filter({ hasText: /sent/i })).toBeVisible();

  // The admin hears about it above the box, and Send asks before emailing.
  await expect(admin.getByText(/Kim Agent replied just now/).first()).toBeVisible();
  await expect(eye(admin)).toHaveAttribute("data-tone", "viewing");
  await admin.getByRole("button", { name: "Send reply" }).click();
  const check = admin.getByRole("alert").filter({ hasText: "Send your reply anyway?" });
  await expect(check).toBeVisible();
  await screenshots(admin, "check");

  // "Show it first" loads Kim's reply into the timeline and keeps the admin's draft.
  await check.getByRole("button", { name: "Show it first" }).click();
  await expect(admin.getByText("Try the HDMI input button on the remote.")).toBeVisible();
  await expect(admin.getByText(/Kim Agent replied just now/)).toHaveCount(0);
  await expect(adminBox).toHaveText("I'll send someone up with a cable.");

  // Now nothing is new, so Send goes straight through.
  await admin.getByRole("button", { name: "Send reply" }).click();
  await expect(admin.getByRole("alert").filter({ hasText: "Send your reply anyway?" })).toHaveCount(0);
  await expect(admin.getByRole("status").filter({ hasText: /sent/i })).toBeVisible();

  // The agent leaves the ticket: the admin's eye is grey again at once.
  await agent.goto("/tickets");
  await expect(eye(admin)).toHaveAttribute("data-tone", "alone");
  await agent.context().close();
});

test("the eye in both themes, with someone writing", async ({ page: admin, browser }) => {
  await admin.setViewportSize({ width: 1280, height: 900 });
  await ensureAdmin(admin);
  const agent = await (await browser.newContext()).newPage();
  await signIn(agent, AGENT.email, PASSWORD);
  const number = await newTicket(admin, `Projector fan ${RUN}`);
  await admin.goto(`/tickets/${number}`);
  await agent.goto(`/tickets/${number}`);
  await agent.getByRole("textbox", { name: `Reply to ${REQUESTER.name}` }).fill("Checking the projector now.");
  await expect(eye(admin)).toHaveAttribute("data-tone", "writing");
  await eye(admin).click();
  await expect(admin.getByRole("dialog", { name: "On this ticket now" })).toContainText("writing a reply");
  await screenshots(admin, "eye");

  // On a phone the eye and its label stay on screen, next to the number.
  await admin.keyboard.press("Escape");
  await admin.setViewportSize({ width: 390, height: 844 });
  const box = await eye(admin).boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
  await admin.screenshot({ path: "docs/screenshots/step19-presence-eye-phone-light.png" });
  await agent.context().close();
});

/** Light and dark screenshots of the ticket's top half. */
async function screenshots(page: Page, name: string) {
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && !String((a as CSSAnimation).animationName).includes("pulse")).length)).toBe(0);
    await page.screenshot({ path: `docs/screenshots/step19-presence-${name}-${theme}.png` });
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}
