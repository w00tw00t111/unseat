// Canned responses, end to end, without leaving the ticket.
// - An admin saves one for everyone (with a placeholder and a fallback) and
//   one for a department the agent isn't in.
// - The agent opens a ticket, opens the picker from the toolbar, sees the
//   preview filled in from this ticket, and inserts it after their own words.
//   The other department's response isn't offered.
// - The agent saves their draft as a personal response, then inserts it again
//   by typing "/" and its shortcut. The c key opens the picker.
// - The list page shows it as theirs; they suggest it, and the admin shares a copy.

import { expect, test, type Browser, type Page } from "@playwright/test";
import postgres from "postgres";
import { ORG, ensureAdmin, signIn } from "./fixtures";

test.describe.configure({ mode: "serial" });

const RUN = Date.now();
const SHORT = String(RUN).slice(-6);
const AGENT = { name: "Kim Agent", email: `kim.canned.${RUN}@acme-robotics.example` };
const PASSWORD = "correct-horse-canned";
const REQUESTER = { name: "Noor Haddad", address: "noor.haddad@northwind-labs.example" };
const WELCOME = `Welcome ${SHORT}`;
const FACILITIES = `Facilities ${SHORT}`;
const HIDDEN = `Desk move ${SHORT}`;
const MINE = `Printer steps ${SHORT}`;

const appDb = (() => {
  const url = new URL(process.env.E2E_DATABASE_URL!);
  url.pathname = `/unseat_e2e_${process.env.E2E_PORT || 3100}`;
  return postgres(url.toString(), { max: 1, onnotice: () => {} });
})();
test.afterAll(() => appDb.end());

let admin: Page;
let agent: Page;

async function newTicket(page: Page, subject: string): Promise<number> {
  const response = await page.request.post("/api/dev/inbound", {
    data: { from: REQUESTER, to: ORG.supportAddress, subject, text: "The printer on floor 2 jams on every page." },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { ticketNumber: number }).ticketNumber;
}

async function agentPage(browser: Browser): Promise<Page> {
  await admin.goto("/settings/users");
  await admin.getByLabel("Name").fill(AGENT.name);
  await admin.getByLabel("Email").fill(AGENT.email);
  await admin.getByLabel("Temporary password (optional)").fill(PASSWORD);
  await admin.getByRole("button", { name: "Invite teammate" }).click();
  await expect(admin.getByText(AGENT.email, { exact: true })).toBeVisible();
  const page = await (await browser.newContext()).newPage();
  await signIn(page, AGENT.email, PASSWORD);
  await expect(page).toHaveURL(/\/tickets/);
  return page;
}

/** Fills in and saves the open "Save a canned response" modal. */
async function saveResponse(page: Page, fields: { title: string; shortcut?: string; text?: string; scope?: string }) {
  const modal = page.getByTestId("canned-editor");
  await expect(modal).toBeVisible();
  await modal.getByLabel("Title").fill(fields.title);
  if (fields.shortcut !== undefined) await modal.getByLabel("Shortcut").fill(fields.shortcut);
  if (fields.scope) await modal.getByLabel("Who sees it").selectOption({ label: fields.scope });
  if (fields.text) await modal.getByRole("textbox", { name: "Canned response text" }).fill(fields.text);
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal).toBeHidden();
}

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext()).newPage();
  await admin.setViewportSize({ width: 1280, height: 900 });
  await ensureAdmin(admin);
  await appDb`insert into teams (name, position) values (${FACILITIES}, 50)`;
  agent = await agentPage(browser);
  await agent.setViewportSize({ width: 1280, height: 900 });
});

test("an admin saves shared responses on the list page", async () => {
  await admin.goto("/canned-responses");
  await expect(admin.getByRole("heading", { name: "Canned responses" })).toBeVisible();

  await admin.getByRole("button", { name: "New response" }).click();
  await saveResponse(admin, {
    title: WELCOME,
    shortcut: `welcome-${SHORT}`,
    scope: "Everyone",
    text: 'Hi {{requester.first_name | "there"}}, thanks for writing to us about ticket #{{ticket.number}}.',
  });
  await expect(admin.getByRole("status").filter({ hasText: `Saved "${WELCOME}"` })).toBeVisible();

  await admin.getByRole("button", { name: "New response" }).click();
  await saveResponse(admin, { title: HIDDEN, scope: FACILITIES, text: "Facilities will move your desk on Friday." });
  const list = admin.getByRole("list", { name: "Canned responses" });
  await expect(list.getByRole("listitem").filter({ hasText: WELCOME })).toContainText("Everyone");
  await expect(list.getByRole("listitem").filter({ hasText: HIDDEN })).toContainText(FACILITIES);
});

test("an agent inserts one from the picker, filled in from the ticket, after their own words", async () => {
  const number = await newTicket(agent, `Printer jam ${SHORT}`);
  await agent.goto(`/tickets/${number}`);
  const box = agent.getByRole("textbox", { name: `Reply to ${REQUESTER.name}` });
  await box.click();
  await agent.keyboard.type("Quick note first.");
  await agent.keyboard.press("Enter");

  await agent.getByRole("button", { name: "Insert a canned response" }).click();
  const picker = agent.getByTestId("canned-picker");
  await expect(picker).toBeVisible();
  await picker.getByRole("combobox", { name: "Search canned responses" }).fill(SHORT);
  // The department response for Facilities isn't offered to someone outside it.
  await expect(picker.getByRole("option", { name: new RegExp(WELCOME) })).toBeVisible();
  await expect(picker.getByRole("option", { name: new RegExp(HIDDEN) })).toHaveCount(0);
  // The preview is this ticket's: Noor's first name and the ticket number.
  await expect(picker.getByText(`Hi Noor, thanks for writing to us about ticket #${number}.`)).toBeVisible();
  await screenshots(agent, "picker");

  await agent.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await expect(box).toContainText("Quick note first.");
  await expect(box).toContainText(`Hi Noor, thanks for writing to us about ticket #${number}.`);
  await expect(agent.getByRole("status").filter({ hasText: `Inserted "${WELCOME}"` })).toBeVisible();
  // The use is counted (for "Recent" and the list page) in the background.
  await expect.poll(async () => (await appDb`select use_count from canned_responses where title = ${WELCOME}`)[0]?.use_count).toBe(1);
});

test("an agent saves the draft as a personal response and inserts it with /shortcut", async () => {
  const number = await newTicket(agent, `Printer toner ${SHORT}`);
  await agent.goto(`/tickets/${number}`);
  const box = agent.getByRole("textbox", { name: `Reply to ${REQUESTER.name}` });
  await box.fill("Open tray 2, pull the green lever and remove the stuck sheet.");

  await agent.getByRole("toolbar", { name: "Formatting" }).getByRole("button", { name: "Save as canned response" }).click();
  const modal = agent.getByTestId("canned-editor");
  await expect(modal.getByRole("textbox", { name: "Canned response text" })).toContainText("pull the green lever");
  // Agents can't pick a scope: theirs is personal.
  await expect(modal.getByRole("combobox", { name: "Who sees it" })).toHaveCount(0);
  await expect(modal.getByText("Only me", { exact: true })).toBeVisible();
  await screenshots(agent, "save");
  await saveResponse(agent, { title: MINE, shortcut: `tray-${SHORT}` });

  // Empty the box, then type "/" and the shortcut: the quick list offers it.
  await box.fill("");
  await box.click();
  await agent.keyboard.type(`/tray-${SHORT}`);
  const menu = agent.getByTestId("canned-slash-menu");
  await expect(menu.getByRole("option", { name: new RegExp(MINE) })).toBeVisible();
  await screenshots(agent, "slash");
  await agent.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await expect(box).toContainText("pull the green lever");
  await expect(box).not.toContainText(`/tray-${SHORT}`);

  // Esc closes the quick list and leaves what was typed.
  await box.fill("");
  await box.click();
  await agent.keyboard.type("/zzz");
  await expect(menu).toContainText('No canned response matches "/zzz"');
  await agent.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(box).toHaveText("/zzz");

  // c (outside the text) opens the picker; its Recent filter has both used responses.
  await box.fill("");
  await agent.getByRole("heading", { level: 1 }).first().click();
  await agent.keyboard.press("c");
  const picker = agent.getByTestId("canned-picker");
  await expect(picker).toBeVisible();
  await picker.getByRole("button", { name: /^Recent/ }).click();
  await expect(picker.getByRole("option", { name: new RegExp(MINE) })).toBeVisible();
  await expect(picker.getByRole("option", { name: new RegExp(WELCOME) })).toBeVisible();
  await agent.keyboard.press("Escape");
  await expect(picker).toBeHidden();

  // The reply still sends as usual.
  await box.fill("All sorted, thanks.");
  await agent.getByRole("button", { name: "Send reply" }).click();
  await expect(agent.getByRole("status").filter({ hasText: /sent/i })).toBeVisible();
});

test("the agent suggests their response, and the admin shares a copy with everyone", async () => {
  await agent.goto("/canned-responses");
  const row = agent.getByRole("listitem").filter({ hasText: MINE });
  await expect(row).toContainText("Personal");
  // The other department's response isn't listed for the agent either.
  await expect(agent.getByRole("listitem").filter({ hasText: HIDDEN })).toHaveCount(0);
  await row.getByRole("button", { name: "Suggest for sharing" }).click();
  await expect(row).toContainText("Suggested to admins");

  await admin.goto("/canned-responses");
  await admin.getByLabel("Show").selectOption({ label: "Suggested for sharing (1)" });
  const suggested = admin.getByRole("listitem").filter({ hasText: MINE });
  await expect(suggested).toContainText(`Suggested by ${AGENT.name}`);
  await expect(suggested.getByRole("button", { name: "Edit" })).toHaveCount(0);
  await screenshots(admin, "list");
  await suggested.getByRole("button", { name: "Share a copy" }).click();
  await admin.getByRole("button", { name: "Share a copy" }).last().click();
  await expect(admin.getByRole("status").filter({ hasText: "Shared with everyone" })).toBeVisible();

  // Now the agent has their own copy and the shared one.
  await agent.reload();
  await expect(agent.getByRole("listitem").filter({ hasText: MINE })).toHaveCount(2);
});

test("the picker on a phone", async () => {
  const number = await newTicket(agent, `Printer paper ${SHORT}`);
  await agent.setViewportSize({ width: 390, height: 844 });
  await agent.goto(`/tickets/${number}`);
  await agent.getByRole("button", { name: "Insert a canned response" }).click();
  const picker = agent.getByTestId("canned-picker");
  await expect(picker.getByRole("listbox", { name: "Canned responses" }).getByRole("option").first()).toBeVisible();
  const box = await picker.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
  await expect(picker.getByRole("button", { name: "Insert" })).toBeInViewport();
  await agent.screenshot({ path: "docs/screenshots/step20-canned-picker-phone-light.png" });
});

/** Light and dark screenshots. */
async function screenshots(page: Page, name: string) {
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length)).toBe(0);
    await page.screenshot({ path: `docs/screenshots/step20-canned-${name}-${theme}.png` });
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}
