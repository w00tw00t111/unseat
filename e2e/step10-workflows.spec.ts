// Step 10: workflows, end to end. An admin builds a rule in the When / If /
// Then builder, checks it against recent tickets, and a new email is routed
// by it, with the run shown on the ticket's timeline. Then the rule is
// turned off, moved and deleted.
//
// All specs share one helpdesk, in file order. So the rule built here only
// matches this spec's own ticket (a subject with a per-run token), and
// afterAll deletes it even when a test fails, so it can't touch tickets
// other specs create.

import { expect, test, type Page } from "@playwright/test";
import { ADMIN, ensureAdmin } from "./fixtures";

const TOKEN = `flicker-${Date.now().toString(36)}`;
const RULE = `Flag screen problems ${TOKEN}`;

test.describe.configure({ mode: "serial" });

/** Delete every rule this spec made (this run's or a crashed earlier run's). */
async function deleteOwnRules(page: Page) {
  await ensureAdmin(page);
  await page.goto("/settings/workflows");
  const own = page.getByRole("link", { name: /^Flag screen problems flicker-/ });
  while ((await own.count()) > 0) {
    await own.first().click();
    await page.getByRole("button", { name: "Delete rule" }).click();
    await page.getByRole("button", { name: "Delete rule" }).click();
    await expect(page).toHaveURL(/\/settings\/workflows$/);
  }
}

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  try {
    await deleteOwnRules(page);
  } finally {
    await page.close();
  }
});

test("the sample rule is listed and opens in the builder", async ({ page }) => {
  await ensureAdmin(page);
  await page.goto("/settings/workflows");
  await expect(page.getByRole("heading", { name: "Workflows" })).toBeVisible();
  await page.getByRole("link", { name: "Route VPN issues to the network team" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Route VPN issues to the network team");
  await expect(page.getByLabel("Field for condition 1", { exact: true })).toHaveValue("subject");

  // Dry run: the sample VPN ticket would match.
  await page.getByRole("button", { name: "Check recent tickets" }).click();
  await expect(page.getByText(/of the last \d+ tickets would match/)).toBeVisible();
  await expect(page.getByRole("link", { name: /VPN drops every few minutes from home/ })).toBeVisible();
});

test("an admin builds a rule, and a new email is routed by it", async ({ page, request }) => {
  await deleteOwnRules(page);

  await page.getByRole("link", { name: "New rule" }).click();
  await expect(page).toHaveURL(/\/settings\/workflows\/new$/);

  // Saving without a name is refused, next to the name box.
  await page.getByRole("button", { name: "Create rule" }).click();
  await expect(page.getByText("Give the rule a name.")).toBeVisible();

  await page.getByLabel("Name", { exact: true }).fill(RULE);
  await expect(page.getByLabel("Trigger", { exact: true })).toHaveValue("ticket.created");

  // If: the subject contains this run's token, so only our ticket matches.
  await page.getByRole("button", { name: "Add condition" }).first().click();
  await page.getByLabel("Field for condition 1", { exact: true }).selectOption("subject");
  await page.getByLabel("Operator for condition 1", { exact: true }).selectOption("contains");
  await page.getByLabel("Value for condition 1", { exact: true }).fill(TOKEN);

  // Then: tag it, assign it to the admin, leave a note.
  await page.getByLabel("What action 1 does", { exact: true }).selectOption("add_tag");
  await page.getByLabel("Tag for action 1", { exact: true }).fill("display");
  await page.getByRole("button", { name: "Add action" }).click();
  await page.getByLabel("What action 2 does", { exact: true }).selectOption("assign");
  await page.getByLabel("Person for action 2", { exact: true }).selectOption({ label: ADMIN.name });
  await page.getByRole("button", { name: "Add action" }).click();
  await page.getByLabel("What action 3 does", { exact: true }).selectOption("add_note");
  await page.getByLabel("Note for action 3", { exact: true }).fill("Flagged by a workflow for {{requester.email}}.");

  // No recent ticket has the token yet.
  await page.getByRole("button", { name: "Check recent tickets" }).click();
  await expect(page.getByText(/^0 of the last \d+ tickets would match/)).toBeVisible();

  await page.getByRole("button", { name: "Create rule" }).click();
  await expect(page).toHaveURL(/\/settings\/workflows\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: RULE })).toBeVisible();

  // A new email arrives (the dev inbound route runs the real intake).
  const inbound = await request.post("/api/dev/inbound", {
    data: { from: "jo@acme-robotics.example", subject: `Laptop screen ${TOKEN} all day`, text: "It started after the update." },
  });
  expect(inbound.ok()).toBe(true);
  const { ticketNumber } = (await inbound.json()) as { ticketNumber: number };

  // Workflows run right after the email is stored (in the background of
  // that request), so reload until the run and everything it did show up.
  await page.goto(`/tickets/${ticketNumber}`);
  await expect(async () => {
    await page.reload();
    await expect(page.getByText(/Workflow\s+Flag screen problems flicker-\S+\s+ran/).first()).toBeVisible({ timeout: 2_000 });
    await expect(page.getByText("Flagged by a workflow for jo@acme-robotics.example.")).toBeVisible({ timeout: 2_000 });
    // The tag change is recorded as the workflow (Rule 6).
    await expect(page.getByText("A workflow added tag display")).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
});

test("the rule can be turned off, moved and deleted", async ({ page }) => {
  await ensureAdmin(page);
  await page.goto("/settings/workflows");
  const rules = page.getByRole("list", { name: "Rules, in the order they run" }).getByRole("listitem");
  await expect(rules.filter({ hasText: RULE })).toContainText(/matched 1 time/);

  // Toggles and moves show at once and save in the background; the status
  // line announces each save, so wait for it before reloading.
  const saved = (text: string) => expect(page.getByRole("status").filter({ hasText: text })).toBeAttached();

  await page.getByRole("switch", { name: `"${RULE}" is on` }).click();
  await expect(page.getByRole("switch", { name: `"${RULE}" is on` })).not.toBeChecked();
  await saved(`Turned off "${RULE}"`);

  // It was created last; move it up one.
  const position = async () => (await rules.allInnerTexts()).findIndex((text) => text.includes(RULE));
  const before = await position();
  await page.getByRole("button", { name: `Move "${RULE}" up` }).click();
  await expect.poll(position).toBe(before - 1);
  await saved(`Moved "${RULE}"`);
  await page.reload();
  await expect.poll(position).toBe(before - 1);
  await expect(page.getByRole("switch", { name: `"${RULE}" is on` })).not.toBeChecked();

  await page.getByRole("link", { name: RULE }).click();
  await page.getByRole("button", { name: "Delete rule" }).click();
  await expect(page.getByText("Delete this rule? Timelines keep their history.")).toBeVisible();
  await page.getByRole("button", { name: "Delete rule" }).click();
  await expect(page).toHaveURL(/\/settings\/workflows$/);
  await expect(page.getByRole("link", { name: RULE })).toHaveCount(0);
});
