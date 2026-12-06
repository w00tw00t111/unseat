// Saved views from each person's point of view. One shared view, two agents,
// two different lists: "Me" and "My departments" are worked out for whoever
// is looking, and the sidebar counts are each agent's own.
// - Rae works the default department (Service Desk); Tom works a department
//   of his own. Both open the built-in "My open tickets" and "My
//   departments' unassigned" views and see only their own tickets.
// - A shared view on a field that is later archived warns about it, and its
//   filter on that field matches nothing.
// Making, sharing and managing views are in step14-saved-views and
// step14-views-manage; who can see which department's tickets is in the
// cross-department spec.

import { expect, test, type Browser, type Page } from "@playwright/test";
import postgres from "postgres";
import { ORG, ensureAdmin, signIn } from "./fixtures";

test.describe.configure({ mode: "serial" });

const RUN = Date.now();
const PASSWORD = "perspective-e2e-pass";
const RAE = { name: "Rae Desk", email: `rae.${RUN}@acme-robotics.example` };
const TOM = { name: "Tom Facilities", email: `tom.${RUN}@acme-robotics.example` };
const DEPARTMENT = `Facilities ${RUN}`;
const FIELD = { key: `asset_tag_${RUN}`, label: `Asset tag ${RUN}` };
const ARCHIVED_VIEW = `Tagged assets ${RUN}`;
const DESK = "00000000-0000-4000-8000-00000000c001";

// The app's own database for this run (serve.mjs names it after the port).
const appDb = (() => {
  const url = new URL(process.env.E2E_DATABASE_URL!);
  url.pathname = `/unseat_e2e_${process.env.E2E_PORT || 3100}`;
  return postgres(url.toString(), { max: 1, onnotice: () => {} });
})();
test.afterAll(async () => {
  await appDb`delete from ticket_views where name = ${ARCHIVED_VIEW}`;
  await appDb.end();
});

const sidebar = (page: Page) => page.getByRole("list", { name: "Saved views" });
const tickets = (page: Page) => page.getByRole("list", { name: "Tickets" });
/** The sidebar shows "99+" past 99. */
const countText = (n: number) => (n > 99 ? "99\\+" : String(n));

async function newTicket(page: Page, subject: string): Promise<number> {
  const response = await page.request.post("/api/dev/inbound", {
    data: { from: { address: "noor.haddad@northwind-labs.example", name: "Noor Haddad" }, to: ORG.supportAddress, subject, text: "Details inside." },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { ticketNumber: number }).ticketNumber;
}

/** Invites an agent with a temporary password into the given departments (by label), then signs them in in their own browser. */
async function inviteAndSignIn(admin: Page, browser: Browser, person: { name: string; email: string }, departments: RegExp[]): Promise<Page> {
  await admin.goto("/settings/users");
  await admin.getByLabel("Name").fill(person.name);
  await admin.getByLabel("Email").fill(person.email);
  await admin.getByLabel("Temporary password (optional)").fill(PASSWORD);
  const picker = admin.getByRole("group", { name: "Departments" });
  // The default department starts ticked.
  await expect(picker.getByRole("checkbox", { name: /^Service Desk/ })).toBeChecked();
  // Each checkbox sits inside its label ("Service Desk default", "Facilities 123").
  for (const label of await picker.locator("label").all()) {
    const box = label.getByRole("checkbox");
    const text = (await label.innerText()).trim();
    const wanted = departments.some((d) => d.test(text));
    if ((await box.isChecked()) !== wanted) await box.click();
  }
  await admin.getByRole("button", { name: "Invite teammate" }).click();
  await expect(admin.getByText(person.email, { exact: true })).toBeVisible();

  const page = await (await browser.newContext()).newPage();
  await signIn(page, person.email, PASSWORD);
  await expect(page).toHaveURL(/\/tickets/);
  return page;
}

/** Opens a view from the sidebar and waits for its heading. */
async function openView(page: Page, name: string) {
  await page.goto("/tickets?view=all");
  await sidebar(page).getByRole("link", { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
}

let rae: Page;
let tom: Page;
const subjects = {
  raes: `Rae's printer queue ${RUN}`,
  toms: `Tom's desk lamp ${RUN}`,
  deskUnassigned: `Desk badge reader ${RUN}`,
  facilitiesUnassigned: `Facilities door sticks ${RUN}`,
  facilitiesToms: `Facilities heater noise ${RUN}`,
};

test("each agent sees their own tickets in the same shared views, with their own counts", async ({ page, browser }) => {
  await ensureAdmin(page);
  await appDb`insert into teams (name) values (${DEPARTMENT})`;

  rae = await inviteAndSignIn(page, browser, RAE, [/^Service Desk/]);
  tom = await inviteAndSignIn(page, browser, TOM, [new RegExp(`^${DEPARTMENT}`)]);
  const [{ id: raeId }] = await appDb`select id from users where email = ${RAE.email}`;
  const [{ id: tomId }] = await appDb`select id from users where email = ${TOM.email}`;
  const [{ id: facilities }] = await appDb`select id from teams where name = ${DEPARTMENT}`;
  // The invite put each agent in exactly the departments ticked.
  expect((await appDb`select team_id from team_members where user_id = ${raeId}`).map((r) => r.team_id)).toEqual([DESK]);
  expect((await appDb`select team_id from team_members where user_id = ${tomId}`).map((r) => r.team_id)).toEqual([facilities]);

  const numbers: Record<keyof typeof subjects, number> = {} as never;
  for (const [key, subject] of Object.entries(subjects)) numbers[key as keyof typeof subjects] = await newTicket(page, subject);
  // Let each ticket's background pipeline finish first: the AI step and workflows would undo the changes below.
  const all = Object.values(numbers);
  await expect
    .poll(async () => (await appDb`select count(*)::int as n from tickets where number in ${appDb(all)} and ai_state not in ('pending', 'running')`)[0].n)
    .toBe(all.length);
  await appDb`update tickets set status = 'open', assignee_id = null, team_id = ${DESK} where number in ${appDb(all)}`;
  await appDb`update tickets set assignee_id = ${raeId} where number = ${numbers.raes}`;
  await appDb`update tickets set assignee_id = ${tomId} where number in ${appDb([numbers.toms, numbers.facilitiesToms])}`;
  await appDb`update tickets set team_id = ${facilities} where number in ${appDb([numbers.facilitiesUnassigned, numbers.facilitiesToms])}`;

  // "My open tickets" (shared, built in): the same view, each agent's own tickets.
  await openView(rae, "My open tickets");
  await expect(tickets(rae).getByRole("link").filter({ hasText: subjects.raes })).toBeVisible();
  await expect(tickets(rae).getByRole("link").filter({ hasText: subjects.toms })).toHaveCount(0);
  await expect(tickets(rae).getByRole("link").filter({ hasText: subjects.facilitiesToms })).toHaveCount(0);
  await openView(tom, "My open tickets");
  // Tom's ticket in the Service Desk is his as assignee, though he isn't in that department.
  await expect(tickets(tom).getByRole("link").filter({ hasText: subjects.toms })).toBeVisible();
  await expect(tickets(tom).getByRole("link").filter({ hasText: subjects.facilitiesToms })).toBeVisible();
  await expect(tickets(tom).getByRole("link").filter({ hasText: subjects.raes })).toHaveCount(0);

  // Sidebar counts are per agent: 1 for Rae, 2 for Tom.
  await expect(sidebar(rae).getByRole("link", { name: /^My open tickets/ })).toContainText(/1$/);
  await expect(sidebar(tom).getByRole("link", { name: /^My open tickets/ })).toContainText(/2$/);

  // "My departments' unassigned": Rae gets the Service Desk's, Tom only his department's.
  await openView(rae, "My departments' unassigned");
  await expect(tickets(rae).getByRole("link").filter({ hasText: subjects.deskUnassigned })).toBeVisible();
  await expect(tickets(rae).getByRole("link").filter({ hasText: subjects.facilitiesUnassigned })).toHaveCount(0);
  await expect(tickets(rae).getByRole("link").filter({ hasText: subjects.raes })).toHaveCount(0);
  await openView(tom, "My departments' unassigned");
  await expect(tickets(tom).getByRole("link").filter({ hasText: subjects.facilitiesUnassigned })).toBeVisible();
  await expect(tickets(tom).getByRole("link").filter({ hasText: subjects.deskUnassigned })).toHaveCount(0);
  await expect(tickets(tom).getByRole("listitem")).toHaveCount(1);

  // Counts match each agent's own list: the Service Desk's unassigned open tickets for Rae, one for Tom.
  const [{ n: deskUnassigned }] = await appDb`
    select count(*)::int as n from tickets
    where team_id = ${DESK} and assignee_id is null and status in ('new', 'open', 'pending')`;
  await expect(sidebar(rae).getByRole("link", { name: /^My departments' unassigned/ })).toContainText(new RegExp(`${countText(deskUnassigned)}$`));
  await expect(sidebar(tom).getByRole("link", { name: /^My departments' unassigned/ })).toContainText(/1$/);

  // Screenshots: Tom's view of the shared departments view.
  for (const theme of ["light", "dark"] as const) {
    await tom.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await expect.poll(() => tom.evaluate(() => document.getAnimations().length)).toBe(0);
    await tom.screenshot({ path: `docs/screenshots/step14-views-perspective-${theme}.png` });
  }
  await tom.evaluate(() => document.documentElement.classList.remove("dark"));
});

test("a shared view on an archived field warns, and that filter matches nothing", async () => {
  // A field with a value on Rae's ticket, and a shared view filtering on it.
  const [field] = await appDb`
    insert into field_definitions (entity, key, label, type, position)
    values ('ticket', ${FIELD.key}, ${FIELD.label}, 'text', 999) returning id`;
  await appDb`update tickets set custom = custom || ${appDb.json({ [FIELD.key]: "AR-0042" })} where subject = ${subjects.raes}`;
  const conditions = { all: [{ field: `custom.${FIELD.key}`, op: "eq", value: "AR-0042" }] };
  await appDb`
    insert into ticket_views (name, visibility, created_by, conditions, sort, position)
    values (${ARCHIVED_VIEW}, 'shared', null, ${appDb.json(conditions)}, '{}', 900)`;

  // While the field is active, Rae's view lists her ticket and no warning shows.
  await openView(rae, ARCHIVED_VIEW);
  await expect(tickets(rae).getByRole("link").filter({ hasText: subjects.raes })).toBeVisible();
  await expect(rae.getByRole("note")).toHaveCount(0);

  // Archived: the view warns and its filter on the field matches nothing.
  await appDb`update field_definitions set archived_at = now() where id = ${field.id}`;
  await openView(rae, ARCHIVED_VIEW);
  await expect(rae.getByRole("note").getByText(`Uses ${FIELD.label}, which was archived.`)).toBeVisible();
  await expect(tickets(rae).getByRole("link").filter({ hasText: subjects.raes })).toHaveCount(0);
  await expect(sidebar(rae).getByRole("link", { name: new RegExp(`^${ARCHIVED_VIEW}`) })).toContainText(/0$/);

  await rae.context().close();
  await tom.context().close();
});
