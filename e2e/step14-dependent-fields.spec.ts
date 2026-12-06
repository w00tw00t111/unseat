// Dependent dropdowns, end to end: an admin builds Make → Model → Color
// (the last two by pasting a list), an agent picks the chain on a ticket,
// changing Make clears Model and Color (with Undo), and the inbox filters by
// Model, grouped by Make and narrowed when a Make filter is set.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { ORG, ensureAdmin } from "./fixtures";

test.describe.configure({ mode: "serial" });

const RUN = Date.now();

/** The filters in the inbox URL (?q= is base64url JSON conditions). */
function filtersIn(url: string): unknown {
  const q = new URL(url).searchParams.get("q");
  return q ? JSON.parse(Buffer.from(q, "base64url").toString("utf8")) : null;
}

/** Switches the theme in place and waits until its colour transitions have finished. */
async function setTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
  await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
}

/** Light and dark screenshots of the page, or of one part of it. */
async function screenshots(page: Page, name: string, part?: Locator) {
  for (const theme of ["light", "dark"] as const) {
    await setTheme(page, theme);
    const path = `docs/screenshots/step14-${name}-${theme}.png`;
    if (part) await part.screenshot({ path });
    else await page.screenshot({ path });
  }
  await setTheme(page, "light");
}

async function addField(page: Page, label: string) {
  await page.getByRole("button", { name: "Add field" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a field" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: "Name" }).fill(label);
  return dialog;
}

async function saveField(page: Page, label: string) {
  const dialog = page.getByRole("dialog", { name: "Add a field" });
  await dialog.getByRole("button", { name: "Add field" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: `Added "${label}"` })).toBeVisible();
}

/** Wait for the background AI pipeline to finish, so it can't race the test's own changes. */
async function openTicketWhenAiIsDone(page: Page, number: number) {
  await expect(async () => {
    await page.goto(`/tickets/${number}`);
    await expect(page.getByText(/finished processing|skipped this ticket|couldn't process this ticket/)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
}

let ticketNumber = 0;

test("an admin builds Make → Model → Color, pasting the child options", async ({ page }) => {
  await ensureAdmin(page);
  await page.goto("/settings/fields");
  await expect(page.getByRole("heading", { name: "Ticket fields" })).toBeVisible();

  // Make: an ordinary dropdown.
  const make = await addField(page, "Make");
  await make.getByRole("textbox", { name: "Option 1" }).fill("Toyota");
  await make.getByRole("textbox", { name: "Option 2" }).fill("Honda");
  await make.getByRole("button", { name: "Add option" }).click();
  await make.getByRole("textbox", { name: "Option 3" }).fill("Tesla");
  await saveField(page, "Make");

  // Model depends on Make; its options come from a pasted list.
  const model = await addField(page, "Model");
  await model.getByRole("combobox", { name: "Depends on" }).selectOption({ label: "Make" });
  await model.getByRole("button", { name: "Paste list…" }).click();
  await model
    .getByRole("textbox", { name: "One option per line: Make, option" })
    .fill("Toyota, Corolla\nToyota, Camry\nhonda, Civic\nFord, Focus\nTOYOTA, corolla\nJust a name");
  // The preview counts what will be added, skips the repeat, and lists the lines it can't use.
  await expect(model.getByText("3 options under 2 parents")).toBeVisible();
  await expect(model.getByText("1 already there, skipped")).toBeVisible();
  await expect(model.getByText(`Line 4: there's no "Ford" to put it under.`)).toBeVisible();
  await expect(model.getByText(`Line 6: write it as "Parent, Option".`)).toBeVisible();
  await screenshots(page, "paste");
  await model.getByRole("button", { name: "Add 3 options" }).click();

  // The parent picker filters the list: Toyota has two, Honda one.
  const parentPicker = model.getByRole("combobox", { name: "Make", exact: true });
  await expect(parentPicker.getByRole("option")).toHaveText(["Toyota (2)", "Honda (1)", "Tesla (0)"]);
  await expect(model.getByRole("textbox", { name: /^Option \d$/ })).toHaveCount(2);
  await parentPicker.selectOption("honda");
  await expect(model.getByRole("textbox", { name: "Option 1" })).toHaveValue("Civic");
  await saveField(page, "Model");

  // Color depends on Model. The same name under two parents is fine.
  const color = await addField(page, "Color");
  await color.getByRole("combobox", { name: "Depends on" }).selectOption({ label: "Model" });
  await color.getByRole("button", { name: "Paste list…" }).click();
  await color.getByRole("textbox", { name: "One option per line: Model, option" }).fill("Corolla, Blue\nCivic, Blue\nCivic, Red");
  await expect(color.getByText("3 options under 2 parents")).toBeVisible();
  await color.getByRole("button", { name: "Add 3 options" }).click();
  await saveField(page, "Color");

  const list = page.getByRole("list", { name: "Ticket fields, in display order" });
  await expect(list.getByRole("listitem").filter({ hasText: "Model" }).getByText("depends on Make")).toBeVisible();
  await expect(list.getByRole("listitem").filter({ hasText: "Color" }).getByText("depends on Model")).toBeVisible();

  // A fourth level isn't offered: Color can't be a parent, and what Model depends on is locked.
  const trim = await addField(page, "Trim");
  await expect(trim.getByRole("combobox", { name: "Depends on" }).getByRole("option")).not.toContainText(["Color"]);
  await trim.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Edit Model" }).click();
  await expect(page.getByRole("dialog").getByRole("combobox", { name: "Depends on" })).toBeDisabled();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
});

test("an agent picks the chain; changing Make clears Model and Color, with Undo", async ({ page }) => {
  await ensureAdmin(page);
  const response = await page.request.post("/api/dev/inbound", {
    data: {
      from: { address: "omar.haddad@acme-robotics.example", name: "Omar Haddad" },
      to: ORG.supportAddress,
      subject: `Pool car won't start ${RUN}`,
      text: "The pool car in bay 3 won't start this morning.",
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  ticketNumber = ((await response.json()) as { ticketNumber: number }).ticketNumber;
  await openTicketWhenAiIsDone(page, ticketNumber);

  const panel = page.getByRole("complementary", { name: "Ticket details" });
  const status = panel.getByRole("status");
  const make = panel.getByRole("combobox", { name: "Make" });
  const model = panel.getByRole("combobox", { name: "Model" });
  const color = panel.getByRole("combobox", { name: "Color" });

  // A child waits for its parent.
  await expect(model).toBeDisabled();
  await expect(panel.getByText("Choose a Make first")).toBeVisible();
  await expect(color).toBeDisabled();

  await make.selectOption("honda");
  await expect(status).toHaveText("Make saved");
  await expect(model).toBeEnabled();
  await expect(model.getByRole("option")).toHaveText(["Not set", "Civic"]);
  await model.selectOption("civic");
  await expect(status).toHaveText("Model saved");
  await expect(color.getByRole("option")).toHaveText(["Not set", "Blue", "Red"]);
  await color.selectOption({ label: "Red" });
  await expect(status).toHaveText("Color saved");

  // A new Make clears Model and Color on screen and on the server, in one save.
  await make.selectOption("toyota");
  await expect(status).toContainText("Make saved. Model and Color were cleared.");
  await expect(model).toHaveValue("");
  await expect(model.getByRole("option")).toHaveText(["Not set", "Corolla", "Camry"]);
  await expect(color).toBeDisabled();
  // The panel on its own: the chain, the disabled Color and the "cleared" note.
  await screenshots(page, "chain", panel);

  // Undo puts the whole chain back.
  await status.getByRole("button", { name: "Undo" }).click();
  await expect(status).toHaveText("Values put back");
  await expect(make).toHaveValue("honda");
  await expect(model).toHaveValue("civic");
  await expect(color).toHaveValue("red");

  // Leave the ticket on Toyota › Corolla for the filter test.
  await make.selectOption("toyota");
  await expect(status).toContainText("were cleared");
  await model.selectOption("corolla");
  await expect(status).toHaveText("Model saved");

  // The timeline records each cleared value.
  await page.reload();
  await expect(page.getByText("cleared Model because Make changed").first()).toBeVisible();
  await expect(page.getByText("cleared Color because Model changed").first()).toBeVisible();
});

test("the inbox filters by Model, grouped by Make and narrowed by the Make filter", async ({ page }) => {
  await ensureAdmin(page);
  await page.goto("/tickets?view=all");
  const filters = page.getByRole("group", { name: "Filters" });
  const modelFilter = filters.getByRole("combobox", { name: "Model" });

  // Grouped by Make, with no Make filter set.
  await expect(modelFilter.locator("optgroup")).toHaveCount(2);
  await expect(modelFilter.locator('optgroup[label="Toyota"] option')).toHaveText(["Corolla", "Camry"]);

  await modelFilter.selectOption("corolla");
  await expect.poll(() => filtersIn(page.url())).toEqual({ all: [{ field: "custom.model", op: "eq", value: "corolla" }] });
  const row = page.getByRole("list", { name: "Tickets" }).getByRole("link").filter({ hasText: `Pool car won't start ${RUN}` });
  await expect(row).toBeVisible();

  // Setting Make to Honda drops the Model filter (it no longer fits) and narrows the list.
  await filters.getByRole("combobox", { name: "Make" }).selectOption("honda");
  await expect.poll(() => filtersIn(page.url())).toEqual({ all: [{ field: "custom.make", op: "eq", value: "honda" }] });
  await expect(filters.getByRole("combobox", { name: "Model" }).getByRole("option")).toHaveText(["Any model", "Civic"]);
  await expect(row).toHaveCount(0);
});
