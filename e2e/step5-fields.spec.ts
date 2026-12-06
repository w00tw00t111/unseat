// Step 5: an admin creates a dropdown field in Settings > Fields, an agent
// sets it on a ticket, and the inbox filters by it (Rule 7).
//
// Specs share one database and run in file order, possibly more than once,
// so the field is only created when it doesn't exist yet. "AI can fill" is
// switched off so the mock AI can't set the value before the test does.
// The field is not "required to resolve": that would change other specs.

import { expect, test, type Page } from "@playwright/test";
import { ORG, ensureAdmin } from "./fixtures";

const FIELD = { label: "Office", key: "office", options: ["London", "Berlin", "Remote"] };

test.describe.configure({ mode: "serial" });

/** The filters in the inbox URL (?q= is base64url JSON conditions). */
function filtersIn(url: string): unknown {
  const q = new URL(url).searchParams.get("q");
  return q ? JSON.parse(Buffer.from(q, "base64url").toString("utf8")) : null;
}

async function sendEmail(page: Page, email: { from: { address: string; name: string }; subject: string; text: string }) {
  const response = await page.request.post("/api/dev/inbound", { data: { ...email, to: ORG.supportAddress } });
  expect(response.ok(), await response.text()).toBe(true);
  const result = (await response.json()) as { status: string; ticketNumber: number; createdTicket: boolean };
  expect(result).toMatchObject({ status: "stored", createdTicket: true });
  return result.ticketNumber;
}

/** Wait for the background AI pipeline to finish, so it can't race the test's own changes. */
async function openTicketWhenAiIsDone(page: Page, number: number) {
  await expect(async () => {
    await page.goto(`/tickets/${number}`);
    await expect(page.getByText(/finished processing|skipped this ticket|couldn't process this ticket/)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
}

async function ensureOfficeField(page: Page) {
  await page.goto("/settings/fields");
  await expect(page.getByRole("heading", { name: "Ticket fields" })).toBeVisible();
  if (await page.getByRole("button", { name: `Edit ${FIELD.label}` }).count()) return;

  await page.getByRole("button", { name: "Add field" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a field" });
  await expect(dialog).toBeVisible();

  // A name that's already taken is refused inline.
  await dialog.getByRole("textbox", { name: "Name" }).fill("device type");
  await dialog.getByRole("textbox", { name: "Option 1" }).fill("x");
  await dialog.getByRole("button", { name: "Add field" }).click();
  await expect(dialog.getByText("Another field already has this name")).toBeVisible();

  await dialog.getByRole("textbox", { name: "Name" }).fill(FIELD.label);
  await expect(dialog.getByText("Another field already has this name")).toHaveCount(0);
  await dialog.getByRole("textbox", { name: "Helps the AI fill this field" }).fill("Which office the requester works from.");
  await dialog.getByRole("textbox", { name: "Option 1" }).fill(FIELD.options[0]);
  await dialog.getByRole("textbox", { name: "Option 2" }).fill(FIELD.options[1]);
  await dialog.getByRole("button", { name: "Add option" }).click();
  await dialog.getByRole("textbox", { name: "Option 3" }).fill(FIELD.options[2]);
  const aiCanFill = dialog.getByRole("switch", { name: "AI can fill" });
  await aiCanFill.click();
  await expect(aiCanFill).not.toBeChecked();
  await dialog.getByRole("button", { name: "Add field" }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: `Added "${FIELD.label}"` })).toBeVisible();
  const row = page.getByRole("listitem").filter({ hasText: FIELD.label });
  await expect(row.getByText(FIELD.key, { exact: true })).toBeVisible();
  await expect(row.getByText("3 options")).toBeVisible();
}

test("an admin adds a dropdown field, a ticket uses it, and the inbox filters by it", async ({ page }) => {
  await ensureAdmin(page);
  await ensureOfficeField(page);

  // Reorder with the keyboard-friendly button: the field moves up one place.
  const list = page.getByRole("list", { name: "Ticket fields, in display order" });
  const labels = async () => (await list.getByRole("listitem").allInnerTexts()).map((t) => t.split("\n")[0].trim());
  const before = await labels();
  const index = before.indexOf(FIELD.label);
  if (index > 0) {
    await page.getByRole("button", { name: `Move ${FIELD.label} up` }).click();
    await expect(page.getByRole("status").filter({ hasText: `Moved "${FIELD.label}"` })).toBeVisible();
    await expect.poll(labels).toEqual([...before.slice(0, index - 1), FIELD.label, before[index - 1], ...before.slice(index + 1)]);
  }

  // Two tickets: one in Berlin, one in London.
  const stamp = Date.now();
  const berlin = await sendEmail(page, {
    from: { address: "jonas@acme-robotics.example", name: "Jonas Weber" },
    subject: `Badge reader at the door is dead ${stamp}`,
    text: "The badge reader at the main door in Berlin stopped working.",
  });
  const london = await sendEmail(page, {
    from: { address: "amelia@acme-robotics.example", name: "Amelia Hart" },
    subject: `Projector in room 4 has no signal ${stamp}`,
    text: "The projector in meeting room 4 says no signal.",
  });

  for (const [number, office] of [
    [berlin, "Berlin"],
    [london, "London"],
  ] as const) {
    await openTicketWhenAiIsDone(page, number);
    await page.getByRole("combobox", { name: FIELD.label, exact: true }).selectOption({ label: office });
    await expect(page.getByRole("status").filter({ hasText: `${FIELD.label} saved` })).toBeVisible();
    await expect(page.getByRole("list", { name: "Timeline" }).getByText(`set ${FIELD.label} to ${office}`)).toBeVisible();
    // The header shows the value as a chip.
    await expect(page.locator("header").getByText(`${FIELD.label}: ${office}`)).toBeVisible();
  }

  // The inbox filter for the new field.
  await page.goto("/tickets?view=all");
  await page.getByRole("combobox", { name: FIELD.label, exact: true }).selectOption({ label: "Berlin" });
  await expect.poll(() => filtersIn(page.url())).toEqual({ all: [{ field: `custom.${FIELD.key}`, op: "eq", value: "berlin" }] });
  const tickets = page.getByRole("list", { name: "Tickets" });
  await expect(tickets.getByRole("link", { name: new RegExp(`Badge reader at the door is dead ${stamp}`) })).toBeVisible();
  await expect(tickets.getByRole("link", { name: new RegExp(`Projector in room 4 has no signal ${stamp}`) })).toHaveCount(0);

  await page.getByRole("combobox", { name: FIELD.label, exact: true }).selectOption({ label: "London" });
  await expect.poll(() => filtersIn(page.url())).toEqual({ all: [{ field: `custom.${FIELD.key}`, op: "eq", value: "london" }] });
  await expect(tickets.getByRole("link", { name: new RegExp(`Projector in room 4 has no signal ${stamp}`) })).toBeVisible();
  await expect(tickets.getByRole("link", { name: new RegExp(`Badge reader at the door is dead ${stamp}`) })).toHaveCount(0);
});
