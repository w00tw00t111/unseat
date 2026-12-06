// Departments on the ticket page and in the inbox, end to end (departments
// are `teams` in the code). The departments are made straight in the
// database: Logistics with a sub-department Fleet, and Finance. Rui works in
// Fleet, Fay in Finance.
// - The inbox Department filter includes sub-departments, and "My
//   departments" means whoever is looking.
// - An @mention in a note adds a colleague from another department, who can
//   then open the ticket. Taking yourself off it sends you back to the inbox.
// - After moving a ticket out of your departments, the inbox says why it's
//   gone, and the timeline says where it went.
// The cross-department rules (hidden tickets, the move warning, Add people)
// are in step14-teams.spec.ts.

import { expect, test, type Browser, type Page } from "@playwright/test";
import postgres from "postgres";
import { ORG, ensureAdmin, signIn } from "./fixtures";

test.describe.configure({ mode: "serial" });

const RUN = Date.now();
const RUI = { name: "Rui Fleet", email: `rui.fleet.${RUN}@acme-robotics.example` };
const FAY = { name: "Fay Finance", email: `fay.finance.${RUN}@acme-robotics.example` };
const PASSWORD = "correct-horse-fleet";
const subjects = {
  depot: `Depot scanner offline ${RUN}`,
  van: `Van 12 tracker silent ${RUN}`,
  invoice: `Invoice export fails ${RUN}`,
  moved: `Fuel card declined ${RUN}`,
};

// The app's own database for this run (serve.mjs names it after the port).
const appDb = (() => {
  const url = new URL(process.env.E2E_DATABASE_URL!);
  url.pathname = `/unseat_e2e_${process.env.E2E_PORT || 3100}`;
  return postgres(url.toString(), { max: 1, onnotice: () => {} });
})();
test.afterAll(() => appDb.end());

/** The filters in the inbox URL (?q= is base64url JSON conditions). */
function filtersIn(url: string): unknown {
  const q = new URL(url).searchParams.get("q");
  return q ? JSON.parse(Buffer.from(q, "base64url").toString("utf8")) : null;
}

/** Light and dark screenshots of one element, once colour transitions have settled. */
async function screenshots(page: Page, target: ReturnType<Page["locator"]>, name: string) {
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
    await target.screenshot({ path: `docs/screenshots/step14-teams-tickets-${name}-${theme}.png` });
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

/** Invite (once) with a temporary password and sign in, in a browser of their own. */
async function signInAgent(admin: Page, browser: Browser, person: { name: string; email: string }): Promise<Page> {
  await admin.goto("/settings/users");
  const row = admin.getByText(person.email, { exact: true });
  if (!(await row.isVisible())) {
    await admin.getByLabel("Name").fill(person.name);
    await admin.getByLabel("Email").fill(person.email);
    await admin.getByLabel("Temporary password (optional)").fill(PASSWORD);
    await admin.getByRole("button", { name: "Invite teammate" }).click();
    await expect(row).toBeVisible();
  }
  // Password, not the emailed link: links share a 5-a-minute limit that step2 needs (D187).
  const page = await (await browser.newContext()).newPage();
  await signIn(page, person.email, PASSWORD);
  await expect(page).toHaveURL(/\/tickets/);
  return page;
}

/** Puts someone in exactly one department (invites start in the default one). */
async function onlyIn(email: string, teamId: string) {
  const [{ id }] = await appDb`select id from users where email = ${email}`;
  await appDb`delete from team_members where user_id = ${id}`;
  await appDb`insert into team_members (team_id, user_id) values (${teamId}, ${id})`;
}

/** A ticket by email, moved into a department once its background steps have finished (they'd overwrite nothing, but keep it calm). */
async function ticketIn(page: Page, subject: string, teamId: string): Promise<number> {
  const response = await page.request.post("/api/dev/inbound", {
    data: { from: { address: "noor.haddad@northwind-labs.example", name: "Noor Haddad" }, to: ORG.supportAddress, subject, text: "Details inside." },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const number = ((await response.json()) as { ticketNumber: number }).ticketNumber;
  await expect
    .poll(async () => (await appDb`select ai_state from tickets where number = ${number}`)[0].ai_state)
    .not.toMatch(/^(pending|running)$/);
  await appDb`update tickets set team_id = ${teamId} where number = ${number}`;
  return number;
}

const tickets = (page: Page) => page.getByRole("list", { name: "Tickets" });
const departmentFilter = (page: Page) => page.getByRole("group", { name: "Filters" }).getByRole("combobox", { name: "Department" });

let rui: Page;
let fay: Page;
const team = { logistics: "", fleet: "", finance: "" };
const numbers = { depot: 0, van: 0, invoice: 0, moved: 0 };

test("the Department filter includes sub-departments, and My departments means whoever is looking", async ({ page, browser }) => {
  await ensureAdmin(page);
  [{ id: team.logistics }] = await appDb`insert into teams (name, position) values ('Logistics', 10) returning id`;
  [{ id: team.fleet }] = await appDb`insert into teams (name, parent_id) values ('Fleet', ${team.logistics}) returning id`;
  [{ id: team.finance }] = await appDb`insert into teams (name, position) values ('Finance', 11) returning id`;
  rui = await signInAgent(page, browser, RUI);
  fay = await signInAgent(page, browser, FAY);
  await onlyIn(RUI.email, team.fleet);
  await onlyIn(FAY.email, team.finance);

  numbers.depot = await ticketIn(page, subjects.depot, team.logistics);
  numbers.van = await ticketIn(page, subjects.van, team.fleet);
  numbers.invoice = await ticketIn(page, subjects.invoice, team.finance);

  // The admin filters by Logistics: its own ticket and Fleet's, not Finance's.
  await page.goto("/tickets?view=all");
  await departmentFilter(page).selectOption({ label: "Logistics" });
  await expect.poll(() => filtersIn(page.url())).toEqual({ all: [{ field: "team", op: "eq", value: team.logistics }] });
  await expect(tickets(page).getByRole("link").filter({ hasText: subjects.depot })).toBeVisible();
  await expect(tickets(page).getByRole("link").filter({ hasText: subjects.van })).toBeVisible();
  await expect(tickets(page).getByRole("link").filter({ hasText: subjects.invoice })).toHaveCount(0);
  // Sub-departments are indented under their parent.
  await expect(departmentFilter(page).getByRole("option", { name: "Fleet" })).toHaveText(`${String.fromCharCode(0x2003)}Fleet`);
  await expect(page.getByRole("note")).toHaveCount(0);

  // Rui (Fleet only): "My departments" is Fleet for him.
  await rui.goto("/tickets?view=all");
  await departmentFilter(rui).selectOption({ label: "My departments" });
  await expect.poll(() => filtersIn(rui.url())).toEqual({ all: [{ field: "team", op: "in", value: [{ $myTeams: true }] }] });
  // The server takes the filter as it is (no "can't be used" notice, no fallback to every ticket).
  await expect(rui.getByRole("note")).toHaveCount(0);
  await expect(tickets(rui).getByRole("link").filter({ hasText: subjects.van })).toBeVisible();
  await expect(tickets(rui).getByRole("link").filter({ hasText: subjects.depot })).toHaveCount(0);
  await expect(tickets(rui).getByRole("link").filter({ hasText: subjects.invoice })).toHaveCount(0);
  await screenshots(rui, rui.getByRole("main"), "filter");

  // The seeded "My departments' unassigned" view shows its condition in the quick filter, not as "Custom".
  await rui.goto("/tickets?view=00000000-0000-4000-8000-00000000a005");
  await expect(departmentFilter(rui)).toHaveValue("mine");
  await expect(departmentFilter(rui).locator("option:checked")).toHaveText("My departments");
  await expect(tickets(rui).getByRole("link").filter({ hasText: subjects.van })).toBeVisible();
});

test("an @mention adds a colleague from another department, who can then open the ticket", async () => {
  await rui.goto(`/tickets/${numbers.van}`);
  const sidebar = rui.getByRole("complementary", { name: "Ticket details" });
  await expect(sidebar.getByRole("combobox", { name: "Department" })).toHaveValue(team.fleet);
  // The assignee picker lists the ticket's department first.
  await expect(sidebar.getByRole("combobox", { name: "Assignee" }).locator('optgroup[label="In Fleet"] option')).toHaveText([RUI.name]);

  await fay.goto(`/tickets/${numbers.van}`);
  await expect(fay.getByRole("heading", { name: "404" })).toBeVisible();

  await rui.locator("body").click({ position: { x: 1, y: 1 } });
  await rui.keyboard.press("n");
  const note = rui.getByRole("textbox", { name: "Internal note, only agents see it" });
  await note.fill(`@${FAY.name} can you check the fuel invoice for this van?`);
  await rui.keyboard.press("Control+Enter");
  await expect(rui.getByRole("status").filter({ hasText: `Note added, ${FAY.name} added to the ticket` })).toBeVisible();
  await expect(sidebar.getByRole("list", { name: "People on this ticket" }).getByText(FAY.name)).toBeVisible();
  await expect(rui.getByText(`added ${FAY.name} to this ticket`)).toBeVisible();
  await screenshots(rui, sidebar, "people");

  await fay.goto(`/tickets/${numbers.van}`);
  await expect(fay.getByRole("heading", { level: 1, name: subjects.van })).toBeVisible();
  await fay.goto("/tickets?view=all");
  await expect(tickets(fay).getByRole("link").filter({ hasText: subjects.van })).toBeVisible();
});

test("taking yourself off a ticket you only see as a collaborator sends you back to the inbox", async () => {
  await fay.goto(`/tickets/${numbers.van}`);
  await fay.getByRole("button", { name: `Remove ${FAY.name}` }).click();
  await expect(fay).toHaveURL(new RegExp(`/tickets\\?left=${numbers.van}&why=removed$`));
  await expect(fay.getByRole("status").filter({ hasText: `You're off ticket #${numbers.van}, so it's no longer in your list.` })).toBeVisible();
  await expect(tickets(fay).getByRole("link").filter({ hasText: subjects.van })).toHaveCount(0);
  await fay.goto(`/tickets/${numbers.van}`);
  await expect(fay.getByRole("heading", { name: "404" })).toBeVisible();
  await fay.context().close();
});

test("after a move out of your departments the inbox says why the ticket is gone, and the timeline says where it went", async ({ page }) => {
  numbers.moved = await ticketIn(page, subjects.moved, team.fleet);
  await rui.goto(`/tickets/${numbers.moved}`);
  await rui.getByRole("combobox", { name: "Department" }).selectOption({ label: "Finance" });
  await rui.getByRole("alertdialog", { name: "You won't see this ticket after moving it to another department" }).getByRole("button", { name: "Move ticket" }).click();
  await expect(rui).toHaveURL(new RegExp(`/tickets\\?left=${numbers.moved}&why=moved$`));
  await expect(
    rui.getByRole("status").filter({ hasText: `Ticket #${numbers.moved} moved to a department you don't see, so it's no longer in your list.` }),
  ).toBeVisible();
  await expect(tickets(rui).getByRole("link").filter({ hasText: subjects.moved })).toHaveCount(0);

  await ensureAdmin(page);
  await page.goto(`/tickets/${numbers.moved}`);
  await expect(page.getByText("changed department from Fleet to Finance")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Department" })).toHaveValue(team.finance);
  await rui.context().close();
});
