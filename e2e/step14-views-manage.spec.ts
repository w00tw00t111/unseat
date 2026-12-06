// Step 14: saved views in the sidebar and on Manage views (/tickets/views).
//
// Views are made in the inbox with Save view (e2e/step14-saved-views.spec.ts).
// This file seeds its own straight into the database, so it doesn't depend
// on that dialog, and checks what each person can do with them.

import { expect, test, type Locator, type Page } from "@playwright/test";
import postgres from "postgres";
import { ADMIN, ensureAdmin, signIn } from "./fixtures";

test.describe.configure({ mode: "serial" });

// A new agent each run, so a user left over from an earlier run can't get in the way.
const AGENT = { name: "Vera Views", email: `vera.views.${Date.now()}@acme-robotics.example`, password: "views-e2e-password-1" };
const PREFIX = "E2E view ";
const NAMES = { mine: `${PREFIX}Laptops`, old: `${PREFIX}Old devices`, team: `${PREFIX}Escalations` };

/** The database the server under test uses (same naming as e2e/serve.mjs). */
function database() {
  const url = new URL(process.env.E2E_DATABASE_URL || process.env.TEST_DATABASE_URL || "");
  url.pathname = `/unseat_e2e_${process.env.E2E_PORT || 3100}`;
  return postgres(url.toString(), { max: 1, onnotice: () => {} });
}

const db = database();
let page: Page;
let adminId: string;

/** Seeds three views: one private, one using an archived field, one shared. Clears earlier runs first. */
async function seed() {
  [{ id: adminId }] = await db`select id from users where email = ${ADMIN.email}`;
  await db`delete from ticket_views where name like ${PREFIX + "%"}`;
  await db`delete from ticket_view_prefs where user_id = ${adminId}`;
  await db`
    insert into field_definitions (entity, key, label, type, archived_at)
    values ('ticket', 'e2e_device_type', 'Device type', 'text', now())
    on conflict do nothing`;
  await db`update field_definitions set archived_at = now() where key = 'e2e_device_type'`;
  const everything = { all: [] };
  const oldDevices = { all: [{ field: "custom.e2e_device_type", op: "eq", value: "laptop" }] };
  // Distinct creation times: private views list oldest first.
  await db`insert into ticket_views (name, visibility, created_by, conditions, created_at) values
    (${NAMES.mine}, 'private', ${adminId}, ${db.json(everything)}, now() - interval '2 minutes'),
    (${NAMES.old}, 'private', ${adminId}, ${db.json(oldDevices)}, now() - interval '1 minute')`;
  await db`insert into ticket_views (name, visibility, created_by, conditions, position)
    values (${NAMES.team}, 'shared', ${adminId}, ${db.json(everything)}, 100)`;
}

const sidebar = (p: Page) => p.getByRole("list", { name: "Saved views" });
const manageList = (p: Page) => p.getByRole("list", { name: "Your views" });
/** The view names in a list, in order. */
async function namesIn(list: Locator) {
  return (await list.getByRole("link").allTextContents()).map((t) => t.replace(/\(shared\)|\d+\+?$/g, "").trim()).filter((t) => t.startsWith(PREFIX));
}
async function openManage(p: Page) {
  await p.goto("/tickets/views");
  await expect(manageList(p).getByRole("link", { name: NAMES.mine })).toBeVisible();
}
/** Waits for the next server action this page posts (each change saves with one). */
function nextSave(p: Page) {
  return p.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/tickets/views");
}
/** Waits for the status line that each saved change prints. */
async function saved(p: Page, text: string | RegExp) {
  await expect(p.getByRole("status").filter({ hasText: text })).toBeVisible();
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await ensureAdmin(page);
  await seed();
});

test.afterAll(async () => {
  await page?.close();
  await db.end();
});

test("the sidebar lists your views under Tickets with live counts and a shared marker", async () => {
  await page.goto("/tickets");
  const list = sidebar(page);
  await expect(list.getByRole("link", { name: NAMES.mine })).toBeVisible();
  // Shared views come first (in the team's order), then your own, oldest first.
  expect(await namesIn(list)).toEqual([NAMES.team, NAMES.mine, NAMES.old]);

  // The shared view says so; the private ones don't.
  await expect(list.getByRole("link", { name: NAMES.team })).toContainText("(shared)");
  await expect(list.getByRole("link", { name: NAMES.mine })).not.toContainText("(shared)");

  // Counts stream in: "Laptops" matches every ticket, the archived field's view matches none.
  const [{ total }] = await db`select count(*)::int as total from tickets`;
  const expected = total > 999 ? "999+" : String(total);
  await expect(list.getByRole("link", { name: NAMES.mine })).toContainText(new RegExp(`${expected.replace("+", "\\+")}$`));
  await expect(list.getByRole("link", { name: NAMES.old })).toContainText(/0$/);

  // Opening a view marks it as the current page.
  await list.getByRole("link", { name: NAMES.mine }).click();
  await expect(page).toHaveURL(/\/tickets\?view=[0-9a-f-]{36}$/);
  await expect(list.getByRole("link", { name: NAMES.mine })).toHaveAttribute("aria-current", "page");
  await expect(list.getByRole("link", { name: NAMES.team })).not.toHaveAttribute("aria-current", "page");
});

test("Manage views warns about a view that uses an archived field", async () => {
  await openManage(page);
  const row = manageList(page).getByRole("listitem").filter({ hasText: NAMES.old });
  await expect(row).toContainText("Uses Device type, which was archived.");
  await expect(manageList(page).getByRole("listitem").filter({ hasText: NAMES.mine })).not.toContainText("archived");
});

test("reorders views with the keyboard and by dragging, and keeps the order", async () => {
  await openManage(page);
  const list = manageList(page);

  // Keyboard: focus Escalations' handle and move it down one.
  await page.getByRole("button", { name: `Reorder ${NAMES.team}. Use the up and down arrow keys.` }).focus();
  const keySave = nextSave(page);
  await page.keyboard.press("ArrowDown");
  expect(await namesIn(list)).toEqual([NAMES.mine, NAMES.team, NAMES.old]);
  await expect(page.getByRole("button", { name: new RegExp(`^Reorder ${NAMES.team}`) })).toBeFocused();
  await keySave;
  await saved(page, "Saved your order");

  // Drag: Old devices by its handle up above Laptops.
  const handle = page.getByRole("button", { name: new RegExp(`^Reorder ${NAMES.old}`) });
  const target = page.getByRole("button", { name: new RegExp(`^Reorder ${NAMES.mine}`) });
  const from = (await handle.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  const dragSave = nextSave(page);
  await page.mouse.down();
  for (let step = 1; step <= 8; step++) await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + ((to.y - from.y - 8) * step) / 8);
  await page.mouse.up();
  await expect.poll(() => namesIn(list)).toEqual([NAMES.old, NAMES.mine, NAMES.team]);
  await dragSave;

  // Both survive a reload, and the sidebar uses the same order.
  await openManage(page);
  expect(await namesIn(manageList(page))).toEqual([NAMES.old, NAMES.mine, NAMES.team]);
  // The sidebar streams in after the page.
  await expect.poll(() => namesIn(sidebar(page))).toEqual([NAMES.old, NAMES.mine, NAMES.team]);
});

test("a hidden view leaves the sidebar but stays on Manage views", async () => {
  await openManage(page);
  await page.getByRole("button", { name: `Hide ${NAMES.old} from your sidebar` }).click();
  await saved(page, "Hidden from your sidebar");
  await expect(sidebar(page).getByRole("link", { name: NAMES.old })).toHaveCount(0);
  await expect(manageList(page).getByRole("listitem").filter({ hasText: NAMES.old })).toContainText("Hidden");

  await page.reload();
  await page.getByRole("button", { name: `Show ${NAMES.old} in your sidebar` }).click();
  await saved(page, "Shown in your sidebar");
  await expect(sidebar(page).getByRole("link", { name: NAMES.old })).toBeVisible();
});

test("the starred view opens first and is highlighted on plain /tickets", async () => {
  await openManage(page);
  await page.getByRole("button", { name: `Open ${NAMES.team} first` }).click();
  await saved(page, "Tickets opens this view first");
  await expect(page.getByRole("button", { name: `${NAMES.team} opens first. Stop opening it first` })).toHaveAttribute("aria-pressed", "true");

  await page.goto("/tickets");
  await expect(sidebar(page).getByRole("link", { name: NAMES.team })).toHaveAttribute("aria-current", "page");

  // Unstar: plain /tickets goes back to the first view.
  await openManage(page);
  await page.getByRole("button", { name: `${NAMES.team} opens first. Stop opening it first` }).click();
  await saved(page, "Tickets opens your first view");
});

test("renames and deletes a view you own", async () => {
  await openManage(page);
  await page.getByRole("button", { name: `More for ${NAMES.mine}` }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const dialog = page.getByRole("dialog", { name: `Rename "${NAMES.mine}"` });
  await dialog.getByLabel("Name").fill(`${PREFIX}Loaner laptops`);
  await dialog.getByRole("button", { name: "Save name" }).click();
  await expect(dialog).toBeHidden();
  await saved(page, "Renamed the view");
  await expect(sidebar(page).getByRole("link", { name: `${PREFIX}Loaner laptops` })).toBeVisible();

  await page.getByRole("button", { name: `More for ${PREFIX}Loaner laptops` }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const confirm = page.getByRole("dialog", { name: `Delete "${PREFIX}Loaner laptops"?` });
  await expect(confirm).toContainText("It disappears from your sidebar. Tickets aren't changed.");
  await confirm.getByRole("button", { name: "Delete view" }).click();
  await saved(page, "Deleted the view");
  await expect(manageList(page).getByRole("link", { name: `${PREFIX}Loaner laptops` })).toHaveCount(0);
  await expect(sidebar(page).getByRole("link", { name: `${PREFIX}Loaner laptops` })).toHaveCount(0);
});

/** Invites a fresh agent with a temporary password and signs them in, in their own browser. */
async function agentPage(admin: Page): Promise<Page> {
  await admin.goto("/settings/users");
  await admin.getByLabel("Name").fill(AGENT.name);
  await admin.getByLabel("Email").fill(AGENT.email);
  await admin.getByLabel("Temporary password (optional)").fill(AGENT.password);
  await admin.getByRole("button", { name: "Invite teammate" }).click();
  await expect(admin.getByText(AGENT.email, { exact: true })).toBeVisible();
  // Password, not the emailed link: links share a 5-a-minute limit that step2 needs (D187).
  const agent = await (await admin.context().browser()!.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await signIn(agent, AGENT.email, AGENT.password);
  await expect(agent).toHaveURL(/\/tickets/);
  return agent;
}

test("an agent can arrange a shared view but only an admin can change it", async () => {
  const agent = await agentPage(page);
  try {
    await openManageFor(agent, NAMES.team);
    // No rename, delete or sharing on a team view; a copy of their own instead.
    await agent.getByRole("button", { name: `More for ${NAMES.team}` }).click();
    await expect(agent.getByRole("menuitem", { name: "Save as my view" })).toBeVisible();
    await expect(agent.getByRole("menuitem", { name: "Rename" })).toHaveCount(0);
    await expect(agent.getByRole("menuitem", { name: "Delete" })).toHaveCount(0);
    await expect(agent.getByRole("menuitem", { name: /^Make private/ })).toHaveCount(0);
    await agent.getByRole("menuitem", { name: "Save as my view" }).click();
    await saved(agent, "Saved a copy as your own view");
    await expect(manageList(agent).getByRole("listitem").filter({ hasText: "Only you" }).filter({ hasText: NAMES.team })).toBeVisible();
    await expect(agent.getByRole("button", { name: "Use this order for everyone" })).toHaveCount(0);

    // The admin's private views never show up for the agent.
    await expect(manageList(agent).getByRole("link", { name: NAMES.old })).toHaveCount(0);
  } finally {
    await db`delete from ticket_views where name like ${PREFIX + "%"} and created_by <> ${adminId}`;
    await agent.context().close();
  }
});

async function openManageFor(p: Page, name: string) {
  await p.goto("/tickets/views");
  await expect(manageList(p).getByRole("link", { name, exact: true })).toBeVisible();
}
