// Step 11: an urgent ticket shows an SLA countdown, turns amber at 75
// percent, breaches on time, notifies its assignee once, and shows up under
// "Breached" in the inbox.
//
// Time is moved by backdating the ticket in the database (as if it arrived
// earlier) and then calling the sweep, exactly as a scheduler would. Nothing
// waits on the clock.
//
// Specs share one database and may run more than once, so the test makes
// its own 24/7 calendar and a policy that only matches "SLA drill" subjects
// (created through the editors the first time), and never touches the
// default policy other specs rely on.

import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { readOutbox } from "@/lib/adapters/email/capture";
import { ADMIN, ORG, OUTBOX, ensureAdmin } from "./fixtures";

test.describe.configure({ mode: "serial" });

const CALENDAR = "E2E around the clock";
const POLICY = "E2E drill desk";
const CRON_SECRET = "e2e-only-cron-secret";

/** The database the server under test uses (same naming as e2e/serve.mjs). */
function database() {
  const url = new URL(process.env.E2E_DATABASE_URL || process.env.TEST_DATABASE_URL || "");
  url.pathname = `/unseat_e2e_${process.env.E2E_PORT || 3100}`;
  return postgres(url.toString(), { max: 1, onnotice: () => {} });
}

/** As if the ticket had arrived `minutes` earlier: every time on it moves back. */
async function backdate(number: number, minutes: number) {
  const sql = database();
  try {
    const [ticket] = await sql`select id from tickets where number = ${number}`;
    const shift = sql`make_interval(mins => ${minutes})`;
    await sql`
      update tickets set
        created_at = created_at - ${shift},
        first_response_due_at = first_response_due_at - ${shift},
        first_response_warn_at = first_response_warn_at - ${shift},
        resolution_due_at = resolution_due_at - ${shift},
        resolution_warn_at = resolution_warn_at - ${shift}
      where id = ${ticket.id}`;
    await sql`update ticket_events set created_at = created_at - ${shift} where ticket_id = ${ticket.id}`;
    await sql`update messages set created_at = created_at - ${shift} where ticket_id = ${ticket.id}`;
  } finally {
    await sql.end();
  }
}

async function countEvents(number: number, type: string): Promise<number> {
  const sql = database();
  try {
    const [row] = await sql`
      select count(*)::int as n from ticket_events e join tickets t on t.id = e.ticket_id
      where t.number = ${number} and e.type = ${type}`;
    return row.n;
  } finally {
    await sql.end();
  }
}

async function sweep(page: Page) {
  const response = await page.request.post("/api/internal/sweep", { headers: { Authorization: `Bearer ${CRON_SECRET}` } });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as { sla?: { warned: number; breached: number } };
}

async function slaEmails(number: number, intro: string) {
  return (await readOutbox(OUTBOX)).filter(
    (m) => m.to.some((t) => t.address === ADMIN.email) && m.subject.includes(`[#${number}]`) && m.text.startsWith(intro),
  );
}

async function ensureCalendarAndPolicy(page: Page) {
  await page.goto("/settings/sla");
  await expect(page.getByRole("heading", { name: "SLA policies" })).toBeVisible();
  // The default policy always exists, even on a helpdesk that never opened this page.
  await expect(page.getByRole("list", { name: "Policies, in the order they're checked" }).getByRole("listitem")).not.toHaveCount(0);

  if ((await page.getByRole("link", { name: CALENDAR, exact: true }).count()) === 0) {
    await page.getByRole("link", { name: "New calendar" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(CALENDAR);
    await page.getByRole("switch", { name: "Open 24/7" }).click();
    await expect(page.getByText("The clock runs around the clock")).toBeVisible();
    await page.getByRole("button", { name: "Create calendar" }).click();
    await expect(page).toHaveURL(/\/settings\/sla\/calendars\/[0-9a-f-]{36}$/);
    await page.goto("/settings/sla");
  }
  await expect(page.getByRole("link", { name: CALENDAR, exact: true })).toBeVisible();

  if ((await page.getByRole("link", { name: POLICY, exact: true }).count()) === 0) {
    await page.getByRole("link", { name: "New policy" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(POLICY);
    await page.getByRole("button", { name: "Add condition" }).click();
    await page.getByRole("combobox", { name: "Field for condition 1" }).selectOption("subject");
    await page.getByRole("combobox", { name: "Operator for condition 1" }).selectOption("contains");
    await page.getByRole("textbox", { name: "Value for condition 1" }).fill("SLA drill");
    await page.getByRole("combobox", { name: "Business hours" }).selectOption({ label: CALENDAR });
    // A bad target is refused next to its input.
    await page.getByRole("textbox", { name: "Urgent first response amount" }).fill("0");
    await page.getByRole("button", { name: "Create policy" }).click();
    await expect(page.locator("#target-urgent-first-error")).toBeVisible();
    await page.getByRole("textbox", { name: "Urgent first response amount" }).fill("1");
    await expect(page.getByRole("combobox", { name: "Urgent first response unit" })).toHaveValue("h");
    await page.getByRole("button", { name: "Create policy" }).click();
    await expect(page).toHaveURL(/\/settings\/sla\/[0-9a-f-]{36}$/);
    await page.goto("/settings/sla");
  }
  // Custom policies are checked before the default.
  const policies = page.getByRole("list", { name: "Policies, in the order they're checked" }).getByRole("listitem");
  await expect(policies.filter({ hasText: POLICY })).toBeVisible();
  await expect(policies.last()).toContainText("Every ticket no policy above matches");
}

test("an urgent ticket counts down, warns at 75%, breaches once and notifies its assignee", async ({ page }) => {
  await ensureAdmin(page);
  await ensureCalendarAndPolicy(page);

  // A new ticket the drill policy matches.
  const subject = `SLA drill ${Date.now()}: server room is flooding`;
  const response = await page.request.post("/api/dev/inbound", {
    data: { from: { address: "noor.haddad@northwind-labs.example", name: "Noor Haddad" }, to: ORG.supportAddress, subject, text: "Water is coming in under the server room door." },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const { ticketNumber: number } = (await response.json()) as { ticketNumber: number };

  // Let the mock AI finish so it can't race the changes below.
  await expect(async () => {
    await page.goto(`/tickets/${number}`);
    await expect(page.getByText(/finished processing|skipped this ticket|couldn't process this ticket/)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });

  await page.getByRole("combobox", { name: "Priority" }).selectOption("urgent");
  await expect(page.getByRole("status").filter({ hasText: "Priority saved" })).toBeVisible();
  await page.getByRole("button", { name: "Assign to me" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Assigned to you" })).toBeVisible();

  // Green countdown, and the timeline says which policy applied and why.
  await page.reload();
  const chip = page.getByTestId("sla-chip");
  await expect(chip).toHaveAttribute("data-sla-tone", "ok");
  // 59 minutes and some seconds left rounds up to "1h".
  await expect(chip).toContainText(/First response due in (59m|1h)\b/);
  const timeline = page.getByRole("list", { name: "Timeline" });
  await expect(timeline.getByText(`applied ${POLICY} (Urgent) (matched on subject)`, { exact: false })).toBeVisible();

  // 50 minutes later (83% of the 1-hour target): the chip is amber on read,
  // before the sweep has run.
  await backdate(number, 50);
  await page.reload();
  await expect(chip).toHaveAttribute("data-sla-tone", "warning");
  await expect(chip).toContainText(/First response due in (9|10)m/);
  expect(await countEvents(number, "sla_warning")).toBe(0);

  // The sweep records the warning once and emails the assignee.
  await sweep(page);
  await sweep(page);
  expect(await countEvents(number, "sla_warning")).toBe(1);
  await page.reload();
  await expect(timeline.getByText("warned: first response is past 75% of its target", { exact: false })).toBeVisible();
  await expect.poll(async () => (await slaEmails(number, "A ticket is close to breaching its SLA.")).length).toBe(1);

  // 20 more minutes: overdue. Red on read, then the breach is recorded once.
  await backdate(number, 20);
  await sweep(page);
  await sweep(page);
  await page.reload();
  await expect(chip).toHaveAttribute("data-sla-tone", "breached");
  await expect(chip).toContainText(/First response overdue by (9|10|11)m/);
  await expect(timeline.getByText("recorded a breach: first response was due", { exact: false })).toBeVisible();
  expect(await countEvents(number, "sla_breached")).toBe(1);
  expect(await countEvents(number, "sla_warning")).toBe(1);
  // The assignee is also an admin, so exactly one breach email.
  await expect.poll(async () => (await slaEmails(number, "A ticket has breached its SLA.")).length).toBe(1);
  // Machine-written mail is marked (RFC 3834), so out-of-office tools don't answer it.
  const alerts = [...(await slaEmails(number, "A ticket is close to breaching its SLA.")), ...(await slaEmails(number, "A ticket has breached its SLA."))];
  expect(alerts.map((m) => m.autoSubmitted)).toEqual(["auto-generated", "auto-generated"]);

  // The inbox lists it under "Breached", not "Breaching soon".
  await page.goto("/tickets?view=all&sla=breached");
  await expect(page.getByRole("combobox", { name: "SLA" })).toHaveValue("breached");
  await expect(page.getByRole("link", { name: new RegExp(subject) })).toBeVisible();
  await page.goto("/tickets?view=all&sla=soon");
  await expect(page.getByRole("link", { name: new RegExp(subject) })).toHaveCount(0);

  // Replying meets first response (late) and the clock moves on to resolution.
  await page.goto(`/tickets/${number}`);
  await page.getByRole("button", { name: /^Reply/ }).click();
  await page.getByRole("textbox", { name: /^Reply to/ }).fill("We're on our way with pumps. Please keep clear of the room.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(timeline.getByText("first response target met late", { exact: false })).toBeVisible();
  await expect(chip).toContainText(/Resolution due in/);
});
