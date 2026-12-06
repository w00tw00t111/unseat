// HR Runbooks, the whole story, end to end:
// 1. An admin makes an onboarding template in Settings > Runbooks, then edits
//    it (a new version).
// 2. An agent starts an onboarding from /runbooks/new: preview, then Start.
// 3. HR finishes their step through the one-task link they were emailed.
// 4. The agent approves the approval step, which lets the next step go ahead.
// 5. The start date moves: open tasks move with it, finished ones don't.
// 6. The last tasks are resolved and the runbook completes itself. Its
//    evidence report lists who did what.
// 7. A confidential urgent offboarding is invisible to agents who aren't on
//    it, even in its own department, and emails no task links before the
//    cut-off (and does once it has passed).
// 8. HR asks for an onboarding through an intake link: it lands as a
//    *requested* runbook, which an agent reviews and starts.
// 9. Screenshots: the evidence report (light, dark, print), the HR Runbooks
//    section and "More filters" on /reports, and the shared "Runbooks" view.
//
// Background work (task links, approvals) runs by calling the sweep, exactly
// as a scheduler would. Nothing waits on the clock.
//
// step16-runbooks-core.spec.ts covers the rest of the agent's screens (a
// stale preview, the task ticket's notes-only composer, cancelling).

import { expect, test, type Browser, type Page } from "@playwright/test";
import postgres from "postgres";
import { readOutbox } from "@/lib/adapters/email/capture";
import { OUTBOX, ensureAdmin, signIn } from "./fixtures";

test.describe.configure({ mode: "serial" });

const RUN = Date.now();
const CRON_SECRET = "e2e-only-cron-secret";
const PASSWORD = "correct-horse-runbooks";
const TEMPLATE = `Field team onboarding ${RUN}`;
const RITA = { name: "Rita Reyes", email: `rita.desk.${RUN}@acme-robotics.example` };
const OTTO = { name: "Otto Okafor", email: `otto.facilities.${RUN}@acme-robotics.example` };
const FACILITIES = `Facilities ${RUN}`;
const JOINER = `Morgan Diaz ${RUN}`;
const LEAVER = `Casey Brook ${RUN}`;
const REQUESTED = `Sam Patel ${RUN}`;
const HR = { name: "Hana Ruiz", email: `hana.ruiz.${RUN}@acme-robotics.example` };
const EXIT_MANAGER = { name: "Lena Ford", email: `lena.ford.${RUN}@acme-robotics.example` };
const EXIT_HR = { name: "Ines Moreau", email: `ines.moreau.${RUN}@acme-robotics.example` };
const INTAKE_HR = { name: "Noor Haddad", email: `noor.haddad.${RUN}@acme-robotics.example` };

// The app's own database for this run (serve.mjs names it after the port).
const appDb = (() => {
  const url = new URL(process.env.E2E_DATABASE_URL!);
  url.pathname = `/unseat_e2e_${process.env.E2E_PORT || 3100}`;
  return postgres(url.toString(), { max: 1, onnotice: () => {} });
})();
test.afterAll(() => appDb.end());

// ---------------------------------------------------------------------------
// Helpers

/** Calls the background sweep the way a scheduler does. */
async function sweep(page: Page) {
  const response = await page.request.post("/api/internal/sweep", { headers: { Authorization: `Bearer ${CRON_SECRET}` } });
  expect(response.ok(), await response.text()).toBe(true);
}

/** The helpdesk's time zone (set at setup); business days are counted in it. */
async function helpdeskZone(): Promise<string> {
  const [row] = await appDb`select value->>'timezone' as tz from settings where key = 'org'`;
  return (row?.tz as string) || "UTC";
}

/** "YYYY-MM-DD" for an instant in a time zone. */
function localDate(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

/** A calendar date moved by `n` weekdays (Saturday and Sunday skipped). */
function addWeekdays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  let left = n;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) left -= 1;
  }
  return d.toISOString().slice(0, 10);
}

/** "Mon 11 Jan 2027", the way the Runbook panel shows a calendar date. */
function longDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** A runbook's task tickets, by task key. */
async function tasksOf(runbookNumber: number) {
  const rows = await appDb`
    select t.number, t.task_key, t.status, t.blocked, t.due_at from tickets t
    join runbooks r on r.id = t.runbook_id join tickets rt on rt.id = r.ticket_id
    where rt.number = ${runbookNumber} and t.task_key is not null order by t.number`;
  return Object.fromEntries(rows.map((r) => [r.task_key as string, r])) as Record<string, { number: number; status: string; blocked: boolean; due_at: Date }>;
}

async function runbookRow(number: number) {
  const [row] = await appDb`
    select r.id, r.state, rt.status, rt.created_via, rt.confidential from runbooks r join tickets rt on rt.id = r.ticket_id where rt.number = ${number}`;
  return row;
}

async function countEvents(number: number, type: string): Promise<number> {
  const [row] = await appDb`
    select count(*)::int as n from ticket_events e join tickets t on t.id = e.ticket_id where t.number = ${number} and e.type = ${type}`;
  return row.n as number;
}

/** Emails in the capture outbox sent to one address. */
async function mailTo(address: string) {
  return (await readOutbox(OUTBOX)).filter((m) => m.to.some((t) => t.address.toLowerCase() === address.toLowerCase()));
}

/** Light and dark screenshots, once colour transitions have settled. */
async function screenshots(page: Page, name: string, target?: ReturnType<Page["locator"]>, fullPage = false) {
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    // Finite transitions only: a looping indicator (a pulse) never "finishes".
    await expect
      .poll(() =>
        page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity).length),
      )
      .toBe(0);
    const path = `docs/screenshots/step16-${name}-${theme}.png`;
    if (target) await target.screenshot({ path });
    else await page.screenshot({ path, fullPage });
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

/** Adds a department in Settings > Departments. */
async function addDepartment(admin: Page, name: string) {
  await admin.goto("/settings/departments");
  await admin.getByRole("button", { name: "Add department" }).first().click();
  const dialog = admin.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("button", { name: "Add department" }).click();
  await expect(admin.getByRole("status")).toContainText(`Added "${name}"`);
}

/** Invites an agent with a temporary password into exactly these departments, then signs them in in their own browser. */
async function inviteAndSignIn(admin: Page, browser: Browser, person: { name: string; email: string }, departments: string[]): Promise<Page> {
  await admin.goto("/settings/users");
  await admin.getByLabel("Name").fill(person.name);
  await admin.getByLabel("Email").fill(person.email);
  await admin.getByLabel("Temporary password (optional)").fill(PASSWORD);
  const picker = admin.getByRole("group", { name: "Departments" });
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

/** The steps of the template editor, one list item each. */
const editorSteps = (page: Page) => page.getByRole("region", { name: /^Steps/ }).locator(":scope > ol > li");

/** Fills one expanded step in the template editor. */
async function fillStep(
  step: ReturnType<Page["locator"]>,
  s: { title: string; owner: { department: string } | { role: string }; days: number; before: boolean; waitsFor?: string[]; approval?: boolean; day1?: boolean },
) {
  await step.getByLabel("Title", { exact: true }).fill(s.title);
  if ("department" in s.owner) {
    await step.getByRole("combobox", { name: "Owner type" }).selectOption("department");
    await step.getByRole("combobox", { name: "Department", exact: true }).selectOption({ label: s.owner.department });
  } else {
    await step.getByRole("combobox", { name: "Owner type" }).selectOption("stakeholder");
    await step.getByRole("combobox", { name: "Role", exact: true }).selectOption(s.owner.role);
  }
  await step.getByLabel("Due", { exact: true }).fill(String(s.days));
  await step.getByRole("combobox", { name: "Before or after" }).selectOption(s.before ? "before" : "after");
  for (const other of s.waitsFor ?? []) await step.getByRole("group", { name: "Waits for" }).getByRole("checkbox", { name: other }).check();
  if (s.approval) await step.getByRole("switch", { name: "Needs an approval" }).click();
  if (s.day1) await step.getByRole("switch", { name: "Blocks Day 1" }).click();
}

// ---------------------------------------------------------------------------
// Shared state, in story order

let admin: Page;
let rita: Page; // agent in Service Desk: runs the onboarding
let otto: Page; // agent in another department
let zone = "UTC";
let startDate = "";
let onboarding = 0; // the runbook ticket's number
let offboarding = 0;
let requested = 0;

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext()).newPage();
  await admin.setViewportSize({ width: 1280, height: 900 });
  await ensureAdmin(admin);
  zone = await helpdeskZone();
  // Due dates from the next weekday on, so nothing in the story starts out overdue,
  // and every stakeholder step falls inside its link's notice window (5 business days).
  const firstDay = addWeekdays(localDate(new Date(), zone), 1);
  startDate = addWeekdays(firstDay, 3);
});

test("an admin makes an onboarding template, then edits it into a new version", async ({ browser }) => {
  await addDepartment(admin, FACILITIES);
  rita = await inviteAndSignIn(admin, browser, RITA, ["Service Desk"]);
  otto = await inviteAndSignIn(admin, browser, OTTO, [FACILITIES]);

  await admin.goto("/settings/runbooks");
  await expect(admin.getByRole("heading", { name: "Runbook templates" })).toBeVisible();
  await admin.getByRole("link", { name: "New onboarding template" }).click();
  await expect(admin).toHaveURL(/\/settings\/runbooks\/new\?kind=onboarding$/);

  await admin.getByLabel("Name", { exact: true }).fill(TEMPLATE);
  await admin.getByLabel("Description (optional)").fill("Field engineers: approval first, then the laptop");
  // A new template opens with one blank step, already expanded.
  await expect(editorSteps(admin)).toHaveCount(1);
  await fillStep(editorSteps(admin).nth(0), { title: "Approve the hire", owner: { department: "Service Desk" }, days: 3, before: true, approval: true });
  await admin.getByRole("button", { name: "Add a step" }).click();
  await fillStep(editorSteps(admin).nth(1), { title: "Sign the welcome pack", owner: { role: "hr" }, days: 2, before: true });
  await admin.getByRole("button", { name: "Create template" }).click();
  await expect(admin).toHaveURL(/\/settings\/runbooks\/[0-9a-f-]{36}$/);
  const version = admin.getByRole("combobox", { name: "Version" });
  await expect(version).toHaveValue("1");

  // The edit: two more steps, the first waiting on the approval.
  await expect(editorSteps(admin)).toHaveCount(2);
  await admin.getByRole("button", { name: "Add a step" }).click();
  await fillStep(editorSteps(admin).nth(2), {
    title: "Image the laptop",
    owner: { department: "Service Desk" },
    days: 1,
    before: true,
    waitsFor: ["Approve the hire"],
  });
  await admin.getByRole("button", { name: "Add a step" }).click();
  await fillStep(editorSteps(admin).nth(3), { title: "Day 1 check", owner: { department: "Service Desk" }, days: 0, before: false, waitsFor: ["Image the laptop"], day1: true });
  await admin.getByRole("button", { name: "Save template" }).click();
  await expect(admin.getByRole("status").filter({ hasText: "Saved as version 2" })).toBeVisible();
  await expect(version).toHaveValue("2");
  await expect(version.locator("option")).toHaveText([/^v2 \(current\)/, /^v1 /]);

  await admin.goto("/settings/runbooks");
  await expect(admin.getByRole("link", { name: new RegExp(TEMPLATE) })).toContainText("4 steps · v2");
});

test("an agent previews the plan and starts an onboarding from that template", async () => {
  await rita.setViewportSize({ width: 1280, height: 1000 });
  await rita.goto("/tickets");
  await rita.getByRole("link", { name: "New runbook" }).click();
  await expect(rita).toHaveURL(/\/runbooks\/new$/);

  await rita.getByRole("combobox", { name: "Template" }).selectOption({ label: `${TEMPLATE} (4 tasks)` });
  await rita.getByLabel("Name", { exact: true }).fill(JOINER);
  await rita.getByLabel("Job title").fill("Field engineer");
  await rita.getByLabel("Employment type").fill("Employee");
  await rita.getByLabel("Start date").fill(startDate);
  await rita.getByLabel("HR name").fill(HR.name);
  await rita.getByLabel("HR email").fill(HR.email);

  await rita.getByRole("button", { name: "Preview tasks" }).click();
  await expect(rita.getByRole("status").filter({ hasText: /tasks planned/ })).toHaveText("4 tasks planned.");
  await expect(rita.getByText(`${TEMPLATE}, version 2.`)).toBeVisible();
  const planned = rita.getByRole("list", { name: "Planned tasks" }).getByRole("listitem");
  await expect(planned).toHaveCount(4);
  await expect(planned.filter({ hasText: /^Approve the hire/ })).toContainText("Approval");
  await expect(planned.filter({ hasText: /^Sign the welcome pack/ })).toContainText(HR.name);
  await expect(planned.filter({ hasText: /^Image the laptop/ })).toContainText("Waits for Approve the hire");
  await expect(planned.filter({ hasText: /^Day 1 check/ })).toContainText("Needed for day 1");
  // Nothing exists until Start.
  expect((await appDb`select count(*)::int as n from runbooks where subject->>'name' = ${JOINER}`)[0].n).toBe(0);

  await rita.getByRole("button", { name: "Start runbook" }).click();
  await expect(rita).toHaveURL(/\/tickets\/\d+$/, { timeout: 30_000 });
  onboarding = Number(rita.url().split("/").pop());

  const panel = rita.getByRole("region", { name: "Onboarding runbook" });
  await expect(panel.getByText("In progress", { exact: true })).toBeVisible();
  await expect(panel.getByText("Version 2")).toBeVisible();
  await expect(panel.getByRole("link", { name: /^#\d+ / })).toHaveCount(4);
  await expect(panel.getByRole("progressbar", { name: "Tasks done" })).toHaveAttribute("aria-valuenow", "0");
  expect((await runbookRow(onboarding)).state).toBe("active");
  expect(await countEvents(onboarding, "runbook_started")).toBe(1);
});

test("HR finishes their step through the emailed one-task link, which then stops working", async ({ browser }) => {
  await sweep(admin);
  const linkMails = async () => (await mailTo(HR.email)).filter((m) => m.subject === `A step for you: Sign the welcome pack: ${JOINER}`);
  await expect.poll(async () => (await linkMails()).length).toBe(1);
  // Calling the sweep again sends nothing new: the link is already out.
  await sweep(admin);
  expect((await linkMails()).length).toBe(1);
  const link = (await linkMails())[0].text.match(/https?:\/\/\S+\/t\/[A-Za-z0-9_-]{43}/)?.[0];
  expect(link, "task link in the email").toBeTruthy();

  // HR has no account: a fresh browser, no sign-in.
  const hr = await (await browser.newContext()).newPage();
  await hr.goto(link!);
  await expect(hr.getByText("A step for you")).toBeVisible();
  await expect(hr.getByRole("heading", { level: 1 })).toContainText("Sign the welcome pack");
  await expect(hr.getByText(/^Due /)).toBeVisible();
  // Nothing else from the help desk: no navigation, no other tickets.
  await expect(hr.getByRole("list", { name: "Saved views" })).toHaveCount(0);
  await hr.getByLabel("Note (optional)").fill("Signed copy is in the HR drive.");
  await hr.getByRole("button", { name: "Mark done" }).click();
  await expect(hr.getByRole("status")).toContainText("Marked done");

  await hr.reload();
  await expect(hr.getByRole("heading", { name: "This link no longer works" })).toBeVisible();
  await expect(hr.getByRole("button", { name: "Mark done" })).toHaveCount(0);
  await hr.context().close();

  const task = (await tasksOf(onboarding)).sign_the_welcome_pack;
  expect(task.status).toBe("resolved");
  expect(await countEvents(task.number, "task_link_sent")).toBe(1);
  expect(await countEvents(task.number, "task_link_used")).toBe(1);

  await rita.goto(`/tickets/${onboarding}`);
  const row = rita.getByRole("region", { name: "Onboarding runbook" }).getByRole("link", { name: /Sign the welcome pack/ });
  await expect(row).toContainText("Done");
  await expect(rita.getByRole("progressbar", { name: "Tasks done" })).toHaveAttribute("aria-valuenow", "1");
});

test("the agent approves the approval step, and the step waiting on it goes ahead", async () => {
  const before = await tasksOf(onboarding);
  expect(before.image_the_laptop.blocked).toBe(true);
  await rita.goto(`/tickets/${before.image_the_laptop.number}`);
  await expect(rita.getByText("Waiting on other tasks")).toBeVisible();

  await rita.goto(`/tickets/${before.approve_the_hire.number}`);
  const card = rita.getByRole("region", { name: "Approval" });
  await expect(card).toContainText("Waiting for a decision");
  // An open approval closes through Approve or Reject, not Resolve.
  await expect(rita.getByRole("button", { name: "Resolve ticket" })).toHaveCount(0);
  await card.getByLabel("Reason (needed to reject)").fill("Headcount confirmed by finance.");
  await card.getByRole("button", { name: "Approve request" }).click();
  await expect(card).toContainText("Approved");
  await expect(card).toContainText(`by ${RITA.name}`);
  await expect(card).toContainText("Headcount confirmed by finance.");

  const after = await tasksOf(onboarding);
  expect(after.approve_the_hire.status).toBe("resolved");
  expect(after.image_the_laptop.blocked).toBe(false);
  expect(after.day_1_check.blocked).toBe(true);
  expect(await countEvents(after.approve_the_hire.number, "approval_decided")).toBe(1);
  expect(await countEvents(after.image_the_laptop.number, "task_unblocked")).toBe(1);
});

test("moving the start date moves the open tasks and leaves finished ones alone", async () => {
  const before = await tasksOf(onboarding);
  await rita.goto(`/tickets/${onboarding}`);
  const panel = rita.getByRole("region", { name: "Onboarding runbook" });
  await panel.getByRole("button", { name: "Change start date" }).click();
  const dialog = rita.getByRole("dialog", { name: "Change the start date" });
  await expect(dialog.getByLabel("Start date")).toHaveValue(startDate);
  const newStart = addWeekdays(startDate, 5);
  await dialog.getByLabel("Start date").fill(newStart);
  await dialog.getByRole("button", { name: "Change date" }).click();
  await expect(dialog).toBeHidden();
  await expect(panel.getByRole("status")).toHaveText("Date changed. 2 open tasks moved.");
  await expect(panel.locator("dl")).toContainText(longDate(newStart));

  const after = await tasksOf(onboarding);
  // Open tasks: five business days later, the same time of day.
  for (const key of ["image_the_laptop", "day_1_check"]) {
    expect(localDate(after[key].due_at, zone), key).toBe(addWeekdays(localDate(before[key].due_at, zone), 5));
  }
  // Finished tasks keep the dates they had.
  for (const key of ["approve_the_hire", "sign_the_welcome_pack"]) {
    expect(after[key].due_at.getTime(), key).toBe(before[key].due_at.getTime());
  }
  expect(await countEvents(onboarding, "runbook_anchor_changed")).toBe(1);
  expect(await countEvents(after.image_the_laptop.number, "field_changed")).toBeGreaterThanOrEqual(1);
  startDate = newStart;
});

test("resolving the last tasks completes the runbook by itself", async () => {
  const tasks = await tasksOf(onboarding);
  for (const key of ["image_the_laptop", "day_1_check"]) {
    await rita.goto(`/tickets/${tasks[key].number}`);
    await rita.getByRole("button", { name: "Resolve ticket" }).click();
    await expect(rita.getByRole("button", { name: "Reopen ticket" })).toBeVisible();
  }

  await expect.poll(async () => (await runbookRow(onboarding)).state).toBe("complete");
  const row = await runbookRow(onboarding);
  expect(row.status).toBe("resolved");
  expect(await countEvents(onboarding, "runbook_completed")).toBe(1);

  await rita.goto(`/tickets/${onboarding}`);
  const panel = rita.getByRole("region", { name: "Onboarding runbook" });
  await expect(panel.getByText("Complete", { exact: true })).toBeVisible();
  await expect(panel.getByRole("progressbar", { name: "Tasks done" })).toHaveAttribute("aria-valuenow", "4");
  await expect(panel.getByRole("button", { name: "Cancel runbook" })).toHaveCount(0);
});

test("the evidence report lists every task, the approval and the link use", async () => {
  await admin.setViewportSize({ width: 1280, height: 900 });
  await admin.goto(`/tickets/${onboarding}`);
  await admin.getByRole("link", { name: "Evidence report" }).click();
  await expect(admin).toHaveURL(new RegExp(`/runbooks/${onboarding}/evidence$`));
  await expect(admin.getByRole("heading", { level: 1 })).toContainText(JOINER);

  const tasks = admin.getByRole("region", { name: /^Tasks/ });
  await expect(tasks.getByRole("row")).toHaveCount(5); // a header and four tasks
  // A step done through a link names the stakeholder, not "system" (D188).
  await expect(tasks.getByRole("row", { name: /Sign the welcome pack/ })).toContainText(HR.name);
  await expect(tasks.getByRole("row", { name: /Image the laptop/ })).toContainText(RITA.name);
  await expect(admin.getByRole("region", { name: /^Approvals/ })).toContainText(RITA.name);
  await expect(admin.getByRole("region", { name: /^Approvals/ })).toContainText("Headcount confirmed by finance.");
  await expect(admin.getByRole("region", { name: /^Task link uses/ })).toContainText("Sign the welcome pack");
  await expect(admin.getByRole("button", { name: "Print or save as PDF" })).toBeVisible();

  await screenshots(admin, "evidence-report", undefined, true);
  // What "Print or save as PDF" produces: the app around the report hidden, black on white.
  await admin.emulateMedia({ media: "print" });
  await expect(admin.getByRole("button", { name: "Print or save as PDF" })).toBeHidden();
  await admin.screenshot({ path: "docs/screenshots/step16-evidence-report-print.png", fullPage: true });
  await admin.emulateMedia({ media: null });
});

test("a confidential urgent offboarding is hidden from other agents and sends no links before the cut-off", async () => {
  const lastDay = addWeekdays(localDate(new Date(), zone), 1);
  await admin.setViewportSize({ width: 1280, height: 1000 });
  await admin.goto("/runbooks/new");
  await admin.getByRole("group", { name: "Kind" }).getByRole("button", { name: "Offboarding" }).click();
  const template = admin.getByRole("combobox", { name: "Template" });
  const urgent = await template.locator("option", { hasText: /^Urgent offboarding/ }).getAttribute("value");
  await template.selectOption(urgent!);
  // Urgent offboarding starts confidential.
  await expect(admin.getByRole("checkbox", { name: /^Confidential/ })).toBeChecked();
  await admin.getByLabel("Name", { exact: true }).fill(LEAVER);
  await admin.getByLabel("Manager's name").fill(EXIT_MANAGER.name);
  await admin.getByLabel("Manager's email").fill(EXIT_MANAGER.email);
  await admin.getByLabel("Last day").fill(lastDay);
  await admin.getByLabel("Access ends at").fill("17:00");
  await admin.getByLabel("HR name").fill(EXIT_HR.name);
  await admin.getByLabel("HR email").fill(EXIT_HR.email);
  await admin.getByRole("button", { name: "Preview tasks" }).click();
  await expect(admin.getByRole("status").filter({ hasText: /tasks planned/ })).toHaveText(/^\d+ tasks planned\.$/);
  await admin.getByRole("button", { name: "Start runbook" }).click();
  await expect(admin).toHaveURL(/\/tickets\/\d+$/, { timeout: 30_000 });
  offboarding = Number(admin.url().split("/").pop());
  const panel = admin.getByRole("region", { name: "Offboarding runbook" });
  await expect(panel.getByText("Confidential", { exact: true })).toBeVisible();

  const row = await runbookRow(offboarding);
  expect(row.confidential).toBe(true);
  const tasks = await tasksOf(offboarding);
  const allConfidential = await appDb`select bool_and(confidential) as yes from tickets where runbook_id = ${row.id}`;
  expect(allConfidential[0].yes).toBe(true);

  // The sweep runs (twice), and still no link goes to the manager or HR before the cut-off.
  await sweep(admin);
  await sweep(admin);
  const tokens = async () =>
    (await appDb`select count(*)::int as n from runbook_task_tokens tt join tickets t on t.id = tt.ticket_id where t.runbook_id = ${row.id}`)[0].n as number;
  expect(await tokens()).toBe(0);
  expect(await mailTo(EXIT_MANAGER.email)).toHaveLength(0);
  expect(await mailTo(EXIT_HR.email)).toHaveLength(0);

  // Not visible to an agent in the same department who isn't on it, nor to another department's agent:
  // not in their lists, and its address (and a task's) is "not found".
  for (const agent of [rita, otto]) {
    await agent.goto("/tickets?view=all");
    await expect(agent.getByRole("list", { name: "Saved views" })).toBeVisible();
    await expect(agent.getByText(`Offboarding: ${LEAVER}`)).toHaveCount(0);
    await agent.getByRole("list", { name: "Saved views" }).getByRole("link", { name: /^Runbooks/ }).click();
    await expect(agent).toHaveURL(/view=/);
    await expect(agent.getByText(`Offboarding: ${LEAVER}`)).toHaveCount(0);
    for (const number of [offboarding, tasks.block_signin.number]) {
      await agent.goto(`/tickets/${number}`);
      await expect(agent.getByRole("heading", { name: "404" })).toBeVisible();
      await expect(agent.getByText(LEAVER)).toHaveCount(0);
    }
    await agent.goto(`/runbooks/${offboarding}/evidence`);
    await expect(agent.getByRole("heading", { name: "404" })).toBeVisible();
  }

  // Once the cut-off has passed, the next sweep sends the held links.
  await appDb`update runbooks set cutoff_at = now() - interval '1 minute' where id = ${row.id}`;
  await sweep(admin);
  await expect.poll(async () => (await mailTo(EXIT_MANAGER.email)).filter((m) => m.subject.startsWith("A step for you:")).length).toBe(1);
  expect(await tokens()).toBeGreaterThanOrEqual(1);
});

test("an HR intake link creates a requested runbook that an agent then starts", async ({ browser }) => {
  const linkName = `Acme Robotics HR ${RUN}`;
  await admin.goto("/settings/runbooks");
  await admin.getByRole("button", { name: "New link" }).click();
  const dialog = admin.getByRole("dialog", { name: "New HR intake link" });
  await dialog.getByLabel("Name").fill(linkName);
  await dialog.getByRole("button", { name: "Make link" }).click();
  const made = admin.getByRole("dialog", { name: "Copy the link now" });
  const url = await made.getByRole("textbox", { name: "Intake link" }).inputValue();
  expect(url).toMatch(/\/intake\/\S+$/);
  await made.getByRole("button", { name: "Done" }).click();
  await expect(admin.getByText(linkName, { exact: true })).toBeVisible();

  // HR has no account.
  const hr = await (await browser.newContext()).newPage();
  await hr.goto(url);
  await hr.getByRole("radiogroup", { name: "Kind of request" }).getByText("Someone is joining").click();
  await hr.getByLabel("Full name").fill(REQUESTED);
  await hr.getByLabel("Job title (optional)").fill("Service technician");
  await hr.getByLabel("First working day").fill(addWeekdays(startDate, 20));
  await hr.getByLabel("Your name").fill(INTAKE_HR.name);
  await hr.getByLabel("Your work email").fill(INTAKE_HR.email);
  await hr.getByRole("button", { name: "Send request" }).click();
  await expect(hr.getByRole("heading", { name: "Request sent" })).toBeVisible();
  await hr.context().close();
  await expect.poll(async () => (await mailTo(INTAKE_HR.email)).filter((m) => m.subject.includes(REQUESTED)).length).toBe(1);

  // A request starts nothing: one ticket, no tasks, waiting for an agent.
  const [request] = await appDb`
    select rt.number, r.state, rt.created_via from runbooks r join tickets rt on rt.id = r.ticket_id where r.subject->>'name' = ${REQUESTED}`;
  expect(request.state).toBe("requested");
  expect(request.created_via).toBe("intake_form");
  requested = request.number as number;
  expect(Object.keys(await tasksOf(requested))).toHaveLength(0);

  await rita.goto(`/tickets/${requested}`);
  const panel = rita.getByRole("region", { name: "Onboarding runbook" });
  await expect(panel.getByText("Requested", { exact: true })).toBeVisible();
  await expect(panel).toContainText("Asked for through the HR intake form.");
  await panel.getByRole("link", { name: "Review and start" }).click();
  await expect(rita).toHaveURL(new RegExp(`/runbooks/new\\?from=${requested}$`));
  await expect(rita.getByRole("heading", { level: 1 })).toHaveText(`Start runbook #${requested}`);
  // The form's answers come filled in.
  await expect(rita.getByLabel("Name", { exact: true })).toHaveValue(REQUESTED);
  await expect(rita.getByLabel("Job title")).toHaveValue("Service technician");
  await expect(rita.getByLabel("HR email")).toHaveValue(INTAKE_HR.email);

  await rita.getByRole("combobox", { name: "Template" }).selectOption({ label: `${TEMPLATE} (4 tasks)` });
  await rita.getByRole("button", { name: "Preview tasks" }).click();
  await expect(rita.getByRole("status").filter({ hasText: /tasks planned/ })).toHaveText("4 tasks planned.");
  await rita.getByRole("button", { name: "Start runbook" }).click();
  await expect(rita).toHaveURL(new RegExp(`/tickets/${requested}$`), { timeout: 30_000 });
  await expect(rita.getByRole("region", { name: "Onboarding runbook" }).getByText("In progress", { exact: true })).toBeVisible();
  expect((await runbookRow(requested)).state).toBe("active");
  expect((await runbookRow(requested)).created_via).toBe("intake_form");
  expect(Object.keys(await tasksOf(requested))).toHaveLength(4);
  // Runbook tickets have no SLA, like their tasks: the tasks' due dates are the targets.
  await expect(rita.getByRole("heading", { level: 1 })).toHaveText(`Onboarding: ${REQUESTED}`);
  await expect(rita.getByTestId("sla-chip")).toHaveCount(0);
  const [sla] = await appDb`select sla_policy_id, first_response_due_at, resolution_due_at from tickets where number = ${requested}`;
  expect(sla).toEqual({ sla_policy_id: null, first_response_due_at: null, resolution_due_at: null });
});

test("the shared Runbooks view lists the running runbooks, without their tasks", async () => {
  await admin.setViewportSize({ width: 1280, height: 900 });
  await admin.goto("/tickets");
  await admin.getByRole("list", { name: "Saved views" }).getByRole("link", { name: /^Runbooks/ }).click();
  await expect(admin).toHaveURL(/view=/);
  const list = admin.getByRole("list", { name: "Tickets" });
  await expect(list.getByRole("link").filter({ hasText: `Onboarding: ${REQUESTED}` })).toBeVisible();
  await expect(list.getByRole("link").filter({ hasText: `Offboarding: ${LEAVER}` })).toBeVisible();
  // No SLA countdown on a runbook, however it started (intake form or New runbook).
  for (const subject of [`Onboarding: ${REQUESTED}`, `Offboarding: ${LEAVER}`]) {
    const row = list.getByRole("listitem").filter({ hasText: subject });
    await expect(row.getByLabel("No SLA")).toBeVisible();
    await expect(row.locator("[data-sla-tone]")).toHaveCount(0);
  }
  // Complete runbooks and task tickets stay out.
  await expect(list.getByRole("link").filter({ hasText: `Onboarding: ${JOINER}` })).toHaveCount(0);
  await expect(list.getByRole("link").filter({ hasText: `Image the laptop: ${REQUESTED}` })).toHaveCount(0);
  await screenshots(admin, "runbooks-view");
});

test("the Reports page has an HR Runbooks section and the runbook filters under More filters", async () => {
  await admin.setViewportSize({ width: 1280, height: 900 });
  await admin.goto("/reports#runbooks");
  const section = admin.locator("section#runbooks");
  await expect(section.getByRole("heading", { name: "HR Runbooks" })).toBeVisible();
  await expect(section.getByTestId("stat-runbooks-started")).toBeVisible();
  await expect(section.getByRole("heading", { name: "Open runbooks" })).toBeVisible();
  await section.scrollIntoViewIfNeeded();
  await screenshots(admin, "reports-runbooks", section);

  const filters = admin.getByRole("form", { name: "Report filters" });
  const more = filters.getByRole("button", { name: /^More filters/ });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await more.click();
  const group = filters.getByRole("group", { name: "More filters" });
  await expect(group.getByRole("combobox", { name: "Runbook kind" })).toBeVisible();
  await group.getByRole("combobox", { name: "Runbook kind" }).selectOption("onboarding");
  await expect(admin).toHaveURL(/runbookKind=onboarding/);
  // A set filter keeps the group open and shows on the button.
  await expect(filters.getByRole("button", { name: "More filters (1)" })).toHaveAttribute("aria-expanded", "true");
  await expect(filters.getByRole("group", { name: "More filters" }).getByRole("combobox", { name: "Runbook kind" })).toHaveValue("onboarding");
  await admin.evaluate(() => window.scrollTo(0, 0));
  await screenshots(admin, "reports-more-filters", filters);
});
