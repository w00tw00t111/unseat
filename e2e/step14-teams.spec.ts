// Departments, end to end: agents see only their own departments' tickets.
// - An admin builds IT › Network and HR in Settings > Departments, invites an
//   HR agent and an IT agent, and makes the IT agent the lead of IT.
// - The HR agent can't see, find or open a Network ticket, even by its
//   address, and their counts leave it out. The IT lead sees it (Network sits
//   under IT).
// - The IT lead moves a ticket to HR: they're warned first, and afterwards
//   it's gone from their list and in the HR agent's.
// - Adding the HR agent to a Network ticket ("People on this ticket") lets
//   them open it.
// (In the code, departments are `teams`.)

import { expect, test, type Browser, type Page } from "@playwright/test";
import postgres from "postgres";
import { ORG, ensureAdmin, signIn } from "./fixtures";

test.describe.configure({ mode: "serial" });

const RUN = Date.now();
const PASSWORD = "correct-horse-departments";
const HANA = { name: "Hana Haddad", email: `hana.hr.${RUN}@acme-robotics.example` };
const IVAN = { name: "Ivan Ito", email: `ivan.it.${RUN}@acme-robotics.example` };
const subjects = {
  hidden: `Core switch down in room 4 ${RUN}`,
  moved: `VPN access for the new HR starter ${RUN}`,
  shared: `Wi-Fi drops in meeting room B ${RUN}`,
};

// The app's own database for this run (serve.mjs names it after the port).
const appDb = (() => {
  const url = new URL(process.env.E2E_DATABASE_URL!);
  url.pathname = `/unseat_e2e_${process.env.E2E_PORT || 3100}`;
  return postgres(url.toString(), { max: 1, onnotice: () => {} });
})();
test.afterAll(() => appDb.end());

/** Light and dark screenshots of the page as it is, once colour transitions have settled. */
async function screenshots(page: Page, name: string) {
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    // Finite transitions only: a looping indicator (a pulse) never "finishes".
    await expect
      .poll(() =>
        page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity).length),
      )
      .toBe(0);
    await page.screenshot({ path: `docs/screenshots/step14-departments-${name}-${theme}.png` });
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

/** A new ticket by email, put straight into a department, once the (mock) AI has finished with it. */
async function ticketIn(page: Page, subject: string, department: string): Promise<number> {
  const response = await page.request.post("/api/dev/inbound", {
    data: { from: { address: "noor.haddad@northwind-labs.example", name: "Noor Haddad" }, to: ORG.supportAddress, subject, text: "Details inside." },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const number = ((await response.json()) as { ticketNumber: number }).ticketNumber;
  await expect
    .poll(async () => (await appDb`select ai_state from tickets where number = ${number}`)[0]?.ai_state)
    .not.toMatch(/^(pending|running)$/);
  await appDb`update tickets set team_id = (select id from teams where name = ${department} and archived_at is null) where number = ${number}`;
  return number;
}

async function departmentId(name: string): Promise<string> {
  const [row] = await appDb`select id from teams where name = ${name} and archived_at is null`;
  return row.id as string;
}

/** Invites an agent with a temporary password into exactly these departments, then signs them in in their own browser. */
async function inviteAndSignIn(admin: Page, browser: Browser, person: { name: string; email: string }, departments: string[]): Promise<Page> {
  await admin.goto("/settings/users");
  await admin.getByLabel("Name").fill(person.name);
  await admin.getByLabel("Email").fill(person.email);
  await admin.getByLabel("Temporary password (optional)").fill(PASSWORD);
  const picker = admin.getByRole("group", { name: "Departments" });
  // The default department starts ticked; each checkbox sits inside its label ("Service Desk default").
  await expect(picker.getByRole("checkbox", { name: /^Service Desk/ })).toBeChecked();
  for (const label of await picker.locator("label").all()) {
    const box = label.getByRole("checkbox");
    const name = (await label.innerText()).replace(/\s*default$/, "").trim();
    if ((await box.isChecked()) !== departments.includes(name)) await box.click();
  }
  await admin.getByRole("button", { name: "Invite teammate" }).click();
  await expect(admin.getByText(person.email, { exact: true })).toBeVisible();

  const page = await (await browser.newContext()).newPage();
  await signIn(page, person.email, PASSWORD);
  await expect(page).toHaveURL(/\/tickets/);
  return page;
}

const ticketList = (page: Page) => page.getByRole("list", { name: "Tickets" });

let admin: Page;
let hana: Page;
let ivan: Page;
const numbers = { hidden: 0, moved: 0, shared: 0 };

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext()).newPage();
  await ensureAdmin(admin);
});

test("an admin builds IT › Network and HR and makes an IT lead", async ({ browser }) => {
  await admin.goto("/settings/departments");
  await expect(admin.getByRole("heading", { name: "Departments" })).toBeVisible();

  for (const [name, inside] of [
    ["IT", null],
    ["Network", "IT"],
    ["HR", null],
  ] as const) {
    await admin.getByRole("button", { name: "Add department" }).first().click();
    const dialog = admin.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Name" }).fill(name);
    if (inside) await dialog.getByRole("combobox", { name: "Inside" }).selectOption({ label: inside });
    await dialog.getByRole("button", { name: "Add department" }).click();
    await expect(admin.getByRole("status")).toContainText(`Added "${name}"`);
  }
  // Network sits under IT.
  await expect(admin.getByRole("button", { name: "Edit IT › Network" })).toBeVisible();

  hana = await inviteAndSignIn(admin, browser, HANA, ["HR"]);
  ivan = await inviteAndSignIn(admin, browser, IVAN, ["IT"]);

  // Ivan leads IT (he gets IT's SLA escalations).
  await admin.goto("/settings/departments");
  const it = admin.getByRole("button", { name: /^IT/ });
  if ((await it.getAttribute("aria-expanded")) !== "true") await it.click();
  await expect(admin.getByRole("list", { name: "People in IT" }).getByText(IVAN.name)).toBeVisible();
  const lead = admin.getByRole("switch", { name: `${IVAN.name} leads IT` });
  await lead.click();
  await expect(lead).toBeChecked();
  await screenshots(admin, "settings");
});

test("an HR agent can't see, find or open a Network ticket; the IT lead can", async () => {
  numbers.hidden = await ticketIn(admin, subjects.hidden, "Network");

  // Not in the HR agent's list, and their counts leave it out (HR has no open tickets yet).
  await hana.goto("/tickets?view=all");
  await expect(ticketList(hana).getByRole("link").filter({ hasText: subjects.hidden })).toHaveCount(0);
  const allOpen = hana.getByRole("list", { name: "Saved views" }).getByRole("link", { name: /^All open/ });
  await expect(allOpen.locator("span.tabular-nums")).toHaveText("0");

  // Searching doesn't find it.
  await hana.getByRole("searchbox", { name: "Search tickets" }).fill(subjects.hidden);
  await hana.getByRole("searchbox", { name: "Search tickets" }).press("Enter");
  await expect(hana).toHaveURL(/search=/);
  await expect(ticketList(hana).getByRole("link").filter({ hasText: subjects.hidden })).toHaveCount(0);

  // Its address is "not found", exactly like a ticket that doesn't exist.
  await hana.goto(`/tickets/${numbers.hidden}`);
  await expect(hana.getByRole("heading", { name: "404" })).toBeVisible();
  await expect(hana.getByText("This page could not be found.")).toBeVisible();
  await expect(hana.getByText(subjects.hidden)).toHaveCount(0);

  // The IT lead sees it: Network is part of IT.
  await ivan.goto("/tickets?view=all");
  await expect(ticketList(ivan).getByRole("link").filter({ hasText: subjects.hidden })).toBeVisible();
});

test("moving a ticket out of your departments warns first, then it leaves your list", async () => {
  numbers.moved = await ticketIn(admin, subjects.moved, "Network");
  const hr = await departmentId("HR");

  await ivan.goto(`/tickets/${numbers.moved}`);
  const department = ivan.getByRole("combobox", { name: "Department" });
  await department.selectOption(hr);
  const warning = ivan.getByRole("alertdialog", { name: "You won't see this ticket after moving it" });
  await expect(warning).toBeVisible();
  await screenshots(ivan, "move-warning");

  // "Keep it here" leaves everything as it was.
  await warning.getByRole("button", { name: "Keep it here" }).click();
  await expect(warning).toHaveCount(0);
  expect((await appDb`select team_id from tickets where number = ${numbers.moved}`)[0].team_id).not.toBe(hr);

  await department.selectOption(hr);
  await ivan.getByRole("alertdialog").getByRole("button", { name: "Move ticket" }).click();
  await expect.poll(async () => (await appDb`select team_id from tickets where number = ${numbers.moved}`)[0].team_id).toBe(hr);

  await ivan.goto("/tickets?view=all");
  await expect(ticketList(ivan).getByRole("link").filter({ hasText: subjects.hidden })).toBeVisible();
  await expect(ticketList(ivan).getByRole("link").filter({ hasText: subjects.moved })).toHaveCount(0);
  await hana.goto("/tickets?view=all");
  await expect(ticketList(hana).getByRole("link").filter({ hasText: subjects.moved })).toBeVisible();
});

test("adding someone to a ticket lets them open it", async () => {
  numbers.shared = await ticketIn(admin, subjects.shared, "Network");
  await hana.goto(`/tickets/${numbers.shared}`);
  await expect(hana.getByRole("heading", { name: "404" })).toBeVisible();

  await admin.goto(`/tickets/${numbers.shared}`);
  await admin.getByRole("button", { name: "Add people" }).click();
  await admin.getByRole("combobox", { name: "Person to add" }).selectOption({ label: HANA.name });
  await admin.getByRole("button", { name: "Add person" }).click();
  const people = admin.getByRole("list", { name: "People on this ticket" });
  await expect(people.getByText(HANA.name)).toBeVisible();
  await screenshots(admin, "people");

  await hana.goto(`/tickets/${numbers.shared}`);
  await expect(hana.getByRole("heading", { level: 1, name: subjects.shared })).toBeVisible();
  await hana.goto("/tickets?view=all");
  await expect(ticketList(hana).getByRole("link").filter({ hasText: subjects.shared })).toBeVisible();
  // The hidden one still isn't there.
  await expect(ticketList(hana).getByRole("link").filter({ hasText: subjects.hidden })).toHaveCount(0);
});
