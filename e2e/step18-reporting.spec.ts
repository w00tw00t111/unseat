// Step 18: Settings > Reporting, the read-only database login for Power BI.
// An admin creates the login and sees its password once, rotates it, shares
// and stops sharing personal data, and removes it. Each step is also checked
// from the database side by logging in as the reporting role. An agent can't
// open the page. Settings > Fields shows the "Personal data" flag.
//
// The role (unseat_reporting) belongs to the whole Postgres server, not to
// this run's database. So the spec clears a leftover from an earlier failed
// run before it starts, and always removes the role when it ends.

import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { ensureAdmin, signIn } from "./fixtures";

test.describe.configure({ mode: "serial" });

/** The name the app used before logins were per database. Cleaned up if an old run left it. */
const LEGACY_ROLE = "unseat_reporting";
/** This database's login name, read from the page's connection details (never hardcoded). */
let ROLE = "";
const AGENT = { name: "Rhea Reports", email: `rhea.reports.${Date.now()}@acme-robotics.example`, password: "reporting-e2e-password-1" };

/** The database the server under test uses (same naming as e2e/serve.mjs). */
function databaseUrl(user?: { name: string; password: string }) {
  const url = new URL(process.env.E2E_DATABASE_URL || process.env.TEST_DATABASE_URL || "");
  url.pathname = `/unseat_e2e_${process.env.E2E_PORT || 3100}`;
  if (user) {
    url.username = user.name;
    url.password = encodeURIComponent(user.password);
  }
  return url.toString();
}

const db = postgres(databaseUrl(), { max: 1, onnotice: () => {} });

/** Logs in as the reporting role, runs one query, and logs out. */
async function asReporting<T>(password: string, work: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(databaseUrl({ name: ROLE, password }), { max: 1, onnotice: () => {}, connect_timeout: 10 });
  try {
    return await work(sql);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

const roleExists = async (name = ROLE) => (await db`select 1 from pg_roles where rolname = ${name}`).length > 0;

/** Role names come from the page, so check them before they go into DDL. */
function ident(name: string): string {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) throw new Error(`Unexpected role name: ${name}`);
  return name;
}

/**
 * Drops the role if it's there. Its privileges in this run's database go
 * first; if another database on the server still grants it access, Postgres
 * refuses, and the error says which one (never touch another install's data).
 */
async function dropRoleIfExists(name = ROLE) {
  if (!name || !(await roleExists(name))) return;
  await db.unsafe(`drop owned by ${ident(name)}`);
  try {
    await db.unsafe(`drop role ${ident(name)}`);
  } catch (err) {
    throw new Error(`${name} is still used by another database on this server, so the spec can't start clean: ${(err as Error).message}`);
  }
}

/** Reads the reporting login's user name from Settings > Reporting. */
async function readRoleName(p: Page): Promise<string> {
  await p.goto("/settings/reporting");
  const user = p.locator("dl > div").filter({ has: p.getByRole("term").getByText("User", { exact: true }) }).getByRole("definition");
  await expect(user).toHaveText(/^unseat_reporting/);
  return (await user.innerText()).trim();
}

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await ensureAdmin(page);
  ROLE = await readRoleName(page);
  // The page must name this database's own login, not the old shared one.
  expect(ROLE).not.toBe(LEGACY_ROLE);
  // A leftover of the old shared name may belong to another database: only tidy it here, never fail on it.
  await dropRoleIfExists(LEGACY_ROLE).catch(() => {});
  await dropRoleIfExists();
});

test.afterAll(async () => {
  await page?.close();
  await dropRoleIfExists().catch((err) => console.error(err));
  await dropRoleIfExists(LEGACY_ROLE).catch(() => {});
  await db.end({ timeout: 1 });
});

/** One row of the "Reporting login" list (a dt label and its dd value). */
const statusRow = (label: string) => page.locator("dl > div").filter({ has: page.getByRole("term").getByText(label, { exact: true }) });
const dialog = (name: string) => page.getByRole("dialog", { name });
const passwordBox = () => page.getByRole("textbox", { name: "Password", exact: true });

test("an admin creates reporting access, rotates it, shares personal data and removes it", async () => {
  await page.goto("/settings/reporting");
  await expect(page.getByRole("heading", { name: "Reporting", exact: true })).toBeVisible();
  await expect(statusRow("Status")).toContainText("Not set up");
  await expect(statusRow("App can manage logins")).toContainText("Yes");

  // Create: the password shows once.
  await page.getByRole("button", { name: "Create reporting access" }).click();
  await expect(page.getByRole("heading", { name: "Password for the reporting login" })).toBeVisible();
  await expect(page.getByText("This is the only time you'll see it.")).toBeVisible();
  const first = await passwordBox().inputValue();
  expect(first).toMatch(/^[A-Za-z0-9_-]{40,}$/);
  await expect(statusRow("Status")).toContainText("Active");
  await expect(statusRow("Personal data")).toContainText("Not shared");

  // The login works, sees the reporting views only, and can't write.
  await asReporting(first, async (sql) => {
    const [row] = await sql`select count(*)::int as n from reporting.tickets`;
    expect(row.n).toBeGreaterThan(0);
    await expect(sql`select email from public.users limit 1`).rejects.toThrow(/permission denied/);
    await expect(sql`select * from reporting_pii.tickets limit 1`).rejects.toThrow(/permission denied/);
    await expect(sql`create table reporting.nope (id int)`).rejects.toThrow(/read-only|permission denied/);
  });

  // Gone after "I've saved it", and gone after a reload.
  await page.getByRole("button", { name: "I've saved it" }).click();
  await expect(passwordBox()).toHaveCount(0);
  await page.reload();
  await expect(statusRow("Status")).toContainText("Active");
  await expect(passwordBox()).toHaveCount(0);
  expect(await page.content()).not.toContain(first);

  // Rotate: a new password, shown once; the old one stops working.
  await page.getByRole("button", { name: "Rotate password" }).click();
  await expect(dialog("Rotate the password?")).toBeVisible();
  await dialog("Rotate the password?").getByRole("button", { name: "Rotate password" }).click();
  await expect(page.getByRole("heading", { name: "New password" })).toBeVisible();
  await expect(page.getByText("Power BI keeps failing to refresh until you give it the new password.")).toBeVisible();
  const second = await passwordBox().inputValue();
  expect(second).toMatch(/^[A-Za-z0-9_-]{40,}$/);
  expect(second).not.toBe(first);
  await expect(asReporting(first, (sql) => sql`select 1`)).rejects.toThrow(/password authentication failed/);
  await asReporting(second, async (sql) => expect((await sql`select 1 as ok`)[0].ok).toBe(1));
  await page.getByRole("button", { name: "I've saved it" }).click();
  await expect(passwordBox()).toHaveCount(0);

  // Share personal data: the dialog lists what becomes visible.
  const share = page.getByRole("switch", { name: "Share personal data" });
  await expect(share).not.toBeChecked();
  await share.click();
  const shareDialog = dialog("Share personal data?");
  await expect(shareDialog).toBeVisible();
  const views = shareDialog.getByRole("list", { name: "Views that become visible" });
  for (const view of ["tickets", "requesters", "messages", "ticket_events", "ticket_custom"]) {
    await expect(views.getByText(`reporting_pii.${view}`, { exact: true })).toBeVisible();
  }
  await shareDialog.getByRole("button", { name: "Share personal data" }).click();
  await expect(shareDialog).toBeHidden();
  await expect(page.getByText("Personal data is now shared")).toBeVisible();
  await expect(statusRow("Personal data")).toContainText("Shared");
  await expect(share).toBeChecked();
  await asReporting(second, async (sql) => {
    const [row] = await sql`select count(*)::int as n from reporting_pii.tickets`;
    expect(row.n).toBeGreaterThan(0);
  });

  // Cancelling the "stop sharing" dialog changes nothing.
  await share.click();
  const unshareDialog = dialog("Stop sharing personal data?");
  await expect(unshareDialog).toBeVisible();
  await unshareDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(unshareDialog).toBeHidden();
  await expect(share).toBeChecked();

  // Stop sharing.
  await share.click();
  await unshareDialog.getByRole("button", { name: "Stop sharing" }).click();
  await expect(page.getByText("Personal data is no longer shared")).toBeVisible();
  await expect(statusRow("Personal data")).toContainText("Not shared");
  await asReporting(second, async (sql) => {
    await expect(sql`select * from reporting_pii.tickets limit 1`).rejects.toThrow(/permission denied/);
  });

  // Remove: the login is gone from the server.
  await page.getByRole("button", { name: "Remove access" }).click();
  const removeDialog = dialog("Remove reporting access?");
  await expect(removeDialog).toBeVisible();
  await removeDialog.getByRole("button", { name: "Remove access" }).click();
  await expect(page.getByText("Reporting access removed")).toBeVisible();
  await expect(statusRow("Status")).toContainText("Not set up");
  await expect(page.getByRole("button", { name: "Create reporting access" })).toBeVisible();
  expect(await roleExists()).toBe(false);

  // Every change is in the admin audit log, never with a password.
  const events = await db`select type, new_value, meta from admin_events where entity = 'reporting_access' order by created_at`;
  expect(events.length).toBeGreaterThanOrEqual(5);
  const logged = JSON.stringify(events);
  expect(logged).not.toContain(first);
  expect(logged).not.toContain(second);
});

test("an agent can't open Settings > Reporting", async () => {
  await page.goto("/settings/users");
  await page.getByLabel("Name").fill(AGENT.name);
  await page.getByLabel("Email").fill(AGENT.email);
  await page.getByLabel("Temporary password (optional)").fill(AGENT.password);
  await page.getByRole("button", { name: "Invite teammate" }).click();
  await expect(page.getByText(AGENT.email, { exact: true })).toBeVisible();

  const agent = await (await page.context().browser()!.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  try {
    await signIn(agent, AGENT.email, AGENT.password);
    await expect(agent).toHaveURL(/\/tickets/);
    await agent.goto("/settings/reporting");
    await expect(agent).toHaveURL(/\/tickets/);
    await expect(agent.getByRole("button", { name: "Create reporting access" })).toHaveCount(0);
    expect(await roleExists()).toBe(false);
  } finally {
    await agent.context().close();
  }
});

test("Settings > Fields marks long text as personal data by default", async () => {
  await page.goto("/settings/fields");
  await expect(page.getByRole("heading", { name: "Ticket fields" })).toBeVisible();
  await page.getByRole("button", { name: "Add field" }).click();
  const add = dialog("Add a field");
  await expect(add).toBeVisible();
  const personal = add.getByRole("switch", { name: "Personal data" });
  const type = add.getByRole("combobox", { name: "Type" });

  // Dropdown (the default type) is not personal data; Paragraph is.
  await expect(personal).not.toBeChecked();
  await type.selectOption({ label: "Paragraph" });
  await expect(personal).toBeChecked();
  await expect(add.getByText("Hidden from Power BI and other reporting tools unless an admin shares personal data.")).toBeVisible();

  const label = `Exit interview notes ${Date.now()}`;
  await add.getByRole("textbox", { name: "Name" }).fill(label);
  await add.getByRole("button", { name: "Add field" }).click();
  await expect(add).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: `Added "${label}"` })).toBeVisible();
  const row = page.getByRole("listitem").filter({ hasText: label });
  await expect(row.getByText("Personal", { exact: true })).toBeVisible();

  // The reporting view gained the field's column, empty in the default view.
  const [field] = await db`select key, sensitive from field_definitions where label = ${label}`;
  expect(field.sensitive).toBe(true);
  const columns = await db`select table_schema from information_schema.columns
    where table_name = 'ticket_custom' and column_name = ${`cf_${field.key}`} order by table_schema`;
  expect(columns.map((c) => c.table_schema)).toEqual(["reporting", "reporting_pii"]);
});

test("an admin removes the old shared login set up by hand before v1.4", async () => {
  // The old name is shared by every database on the server. Only run when no
  // one else has it, so the test never removes someone else's login.
  test.skip(await roleExists(LEGACY_ROLE), `${LEGACY_ROLE} already exists on this server, owned by another database`);
  const dbName = new URL(databaseUrl()).pathname.slice(1);
  await db.unsafe(`create role ${LEGACY_ROLE} nologin`);
  await db.unsafe(`grant connect on database ${ident(dbName)} to ${LEGACY_ROLE}`);
  await db.unsafe(`grant usage on schema reporting to ${LEGACY_ROLE}`);
  await db.unsafe(`grant select on all tables in schema reporting to ${LEGACY_ROLE}`);

  await page.goto("/settings/reporting");
  await expect(page.getByText("Set up by hand before v1.4")).toBeVisible();
  await page.getByRole("button", { name: "Remove old login" }).click();
  const remove = dialog("Remove the old shared login?");
  await expect(remove).toBeVisible();
  await remove.getByRole("button", { name: "Remove old login" }).click();
  await expect(page.getByText("Old shared login removed")).toBeVisible();
  await expect(page.getByText("Set up by hand before v1.4")).toHaveCount(0);
  expect(await roleExists(LEGACY_ROLE)).toBe(false);
});
