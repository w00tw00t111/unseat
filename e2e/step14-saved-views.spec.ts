// Saved views, end to end: views are made by filtering the inbox and then
// "Save view".
// - An agent filters (not resolved, older than 30 days, assigned to me), adds
//   a "+ Filter" condition, saves "My old tickets" (private) and sees it with
//   its count. Changing a filter shows "Modified" with Update view and Reset.
// - An admin saves "Urgent aged tickets" for everyone. The agent sees it as a
//   shared view; their own changes offer "Save as new view", not Update.
// Sidebar order, hiding, defaults and renaming are in step14-views-manage.

import { expect, test, type Browser, type Page } from "@playwright/test";
import postgres from "postgres";
import { ORG, ensureAdmin, signIn } from "./fixtures";

test.describe.configure({ mode: "serial" });

const RUN = Date.now();
const AGENT = { name: "Kim Agent", email: `kim.views.${RUN}@acme-robotics.example` };
const PASSWORD = "correct-horse-saved-views";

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

/** Switches the theme in place and waits until its colour transitions have finished. */
async function screenshots(page: Page, name: string) {
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
    await page.screenshot({ path: `docs/screenshots/step14-${name}-${theme}.png` });
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

async function newTicket(page: Page, subject: string): Promise<number> {
  const response = await page.request.post("/api/dev/inbound", {
    data: { from: { address: "noor.haddad@northwind-labs.example", name: "Noor Haddad" }, to: ORG.supportAddress, subject, text: "Details inside." },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { ticketNumber: number }).ticketNumber;
}

/** Invite the agent (once) with a temporary password and sign them in, in their own browser. */
async function agentPage(admin: Page, browser: Browser): Promise<Page> {
  await admin.goto("/settings/users");
  const row = admin.getByText(AGENT.email, { exact: true });
  if (!(await row.isVisible())) {
    await admin.getByLabel("Name").fill(AGENT.name);
    await admin.getByLabel("Email").fill(AGENT.email);
    await admin.getByLabel("Temporary password (optional)").fill(PASSWORD);
    await admin.getByRole("button", { name: "Invite teammate" }).click();
    await expect(row).toBeVisible();
  }
  // Password, not the emailed link: links share a 5-a-minute limit that step2 needs (D187).
  const agent = await (await browser.newContext()).newPage();
  await signIn(agent, AGENT.email, PASSWORD);
  await expect(agent).toHaveURL(/\/tickets/);
  return agent;
}

const quick = (page: Page, name: string) => page.getByRole("group", { name: "Filters" }).getByRole("combobox", { name, exact: true });
const tickets = (page: Page) => page.getByRole("list", { name: "Tickets" });

let agent: Page;
let numbers: { old: number; fresh: number; urgent: number };

test("an agent filters the inbox and saves a private view", async ({ page, browser }) => {
  await ensureAdmin(page);
  agent = await agentPage(page, browser);

  // Three tickets: one of Kim's from 40 days ago, one of Kim's from today, and an unassigned urgent one from 50 days ago.
  numbers = {
    old: await newTicket(page, `Laptop fan rattles ${RUN}`),
    fresh: await newTicket(page, `Laptop dock flickers ${RUN}`),
    urgent: await newTicket(page, `Server room too warm ${RUN}`),
  };
  // Let each ticket's background pipeline finish first: the AI step sets priority, and would undo the changes below.
  const all = Object.values(numbers);
  await expect
    .poll(async () => (await appDb`select count(*)::int as n from tickets where number in ${appDb(all)} and ai_state not in ('pending', 'running')`)[0].n)
    .toBe(all.length);
  const [{ id: kimId }] = await appDb`select id from users where email = ${AGENT.email}`;
  await appDb`update tickets set assignee_id = ${kimId}, status = 'open' where number in ${appDb([numbers.old, numbers.fresh])}`;
  await appDb`update tickets set created_at = now() - interval '40 days' where number = ${numbers.old}`;
  await appDb`update tickets set created_at = now() - interval '50 days', priority = 'urgent', assignee_id = null where number = ${numbers.urgent}`;

  await agent.goto("/tickets?view=all");
  await quick(agent, "Status").selectOption({ label: "Not resolved" });
  await quick(agent, "Age").selectOption({ label: "Older than 30 days" });
  await quick(agent, "Assignee").selectOption({ label: "Me" });
  // Stored exactly like the spec's example: tokens, never fixed values.
  await expect
    .poll(() => filtersIn(agent.url()))
    .toEqual({
      all: [
        { field: "status", op: "in", value: ["new", "open", "pending"] },
        { field: "created_at", op: "lt", value: { $daysAgo: 30 } },
        { field: "assignee", op: "eq", value: { $me: true } },
      ],
    });
  await expect(tickets(agent).getByRole("link").filter({ hasText: `Laptop fan rattles ${RUN}` })).toBeVisible();
  await expect(tickets(agent).getByRole("link").filter({ hasText: `Laptop dock flickers ${RUN}` })).toHaveCount(0);

  // "+ Filter": any field, from the workflow condition builder.
  await agent.getByRole("button", { name: "Add filter" }).click();
  const more = agent.getByRole("dialog", { name: "More filters" });
  await more.getByRole("button", { name: "Add condition" }).click();
  await more.getByRole("combobox", { name: "Field for condition 1" }).selectOption({ label: "Subject" });
  await more.getByRole("combobox", { name: "Operator for condition 1" }).selectOption("contains");
  await more.getByRole("textbox", { name: "Value for condition 1" }).fill("laptop");
  await screenshots(agent, "views-filter");
  await more.getByRole("button", { name: "Apply filters" }).click();
  await expect(more).toBeHidden();
  await expect(agent.getByRole("button", { name: "Filters (1)" })).toBeVisible();
  await expect(tickets(agent).getByRole("link").filter({ hasText: `Laptop fan rattles ${RUN}` })).toBeVisible();

  // Save view: agents only keep private views, so there's no "Who sees it".
  await agent.getByRole("button", { name: "Save view" }).click();
  const dialog = agent.getByRole("dialog", { name: "Save view" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("My old tickets");
  await expect(dialog.getByText("Who sees it")).toHaveCount(0);
  await screenshots(agent, "views-save");
  await dialog.getByRole("button", { name: "Save view" }).click();

  await expect(agent).toHaveURL(/\/tickets\?view=[0-9a-f-]{36}$/);
  await expect(agent.getByRole("heading", { level: 1, name: "My old tickets" })).toBeVisible();
  await expect(tickets(agent).getByRole("link").filter({ hasText: `Laptop fan rattles ${RUN}` })).toBeVisible();
  await expect(agent.getByText("Modified")).toHaveCount(0);
  await expect(agent.getByRole("status").filter({ hasText: 'Saved "My old tickets"' })).toBeVisible();
  // On a saved view there's no "Clear filters": leaving it means picking another view.
  await expect(agent.getByRole("button", { name: "Clear filters" })).toHaveCount(0);
  // The sidebar lists it with its live count.
  await expect(agent.getByRole("list", { name: "Saved views" }).getByRole("link", { name: /My old tickets/ })).toContainText("1");
  // The message goes by itself after about 4 seconds.
  await expect(agent.getByText('Saved "My old tickets"')).toHaveCount(0, { timeout: 8000 });

  // Changing a filter on a saved view: Modified, with Update view and Reset.
  await quick(agent, "Age").selectOption({ label: "Older than 45 days" });
  await expect(agent.getByText("Modified")).toBeVisible();
  // The next filter change clears the "Saved" message.
  await expect(agent.getByText('Saved "My old tickets"')).toHaveCount(0);
  await expect(agent.getByRole("button", { name: "Clear filters" })).toHaveCount(0);
  await expect(tickets(agent).getByRole("link").filter({ hasText: `Laptop fan rattles ${RUN}` })).toHaveCount(0);
  await expect(agent.getByRole("button", { name: "Update view" })).toBeVisible();
  await screenshots(agent, "views-modified");
  await agent.getByRole("link", { name: "Reset filters" }).click();
  await expect(agent.getByText("Modified")).toHaveCount(0);
  await expect(tickets(agent).getByRole("link").filter({ hasText: `Laptop fan rattles ${RUN}` })).toBeVisible();
});

test("an admin saves a view for everyone; the agent sees it and can only save a copy", async ({ page }) => {
  await ensureAdmin(page);
  await page.goto("/tickets?view=all");
  await quick(page, "Status").selectOption({ label: "Not resolved" });
  await quick(page, "Age").selectOption({ label: "Older than 45 days" });
  await quick(page, "Priority").selectOption({ label: "High or urgent" });
  await quick(page, "Assignee").selectOption({ label: "Unassigned" });
  await expect
    .poll(() => filtersIn(page.url()))
    .toEqual({
      all: [
        { field: "status", op: "in", value: ["new", "open", "pending"] },
        { field: "created_at", op: "lt", value: { $daysAgo: 45 } },
        { field: "priority", op: "in", value: ["high", "urgent"] },
        { field: "assignee", op: "is_empty" },
      ],
    });

  await page.getByRole("button", { name: "Save view" }).click();
  const dialog = page.getByRole("dialog", { name: "Save view" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("Urgent aged tickets");
  await dialog.getByText("Everyone").click();
  await expect(dialog.getByText("Every agent sees it with their own count.")).toBeVisible();
  await screenshots(page, "views-share");
  await dialog.getByRole("button", { name: "Save view" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Urgent aged tickets" })).toBeVisible();
  await expect(page.getByText("Shared view")).toBeVisible();
  await expect(tickets(page).getByRole("link").filter({ hasText: `Server room too warm ${RUN}` })).toBeVisible();

  // The agent sees the team's view in their sidebar, with a count.
  await agent.goto("/tickets?view=all");
  const shared = agent.getByRole("list", { name: "Saved views" }).getByRole("link", { name: /Urgent aged tickets/ });
  await expect(shared).toContainText(/\d/);
  await shared.click();
  await expect(agent.getByRole("heading", { level: 1, name: "Urgent aged tickets" })).toBeVisible();
  await expect(tickets(agent).getByRole("link").filter({ hasText: `Server room too warm ${RUN}` })).toBeVisible();

  // They can't change the team's view, only save their own copy.
  await quick(agent, "Priority").selectOption({ label: "Urgent" });
  await expect(agent.getByText("Modified")).toBeVisible();
  await expect(agent.getByRole("button", { name: "Update view" })).toHaveCount(0);
  await agent.getByRole("button", { name: "Save as new view" }).click();
  const copy = agent.getByRole("dialog", { name: "Save view" });
  await expect(copy.getByRole("textbox", { name: "Name" })).toHaveValue("Urgent aged tickets (copy)");
  await copy.getByRole("textbox", { name: "Name" }).fill("Urgent only, aged");
  await copy.getByRole("button", { name: "Save view" }).click();
  await expect(agent.getByRole("heading", { level: 1, name: "Urgent only, aged" })).toBeVisible();
  await expect(agent.getByText("Shared view")).toHaveCount(0);
  await agent.context().close();
});
