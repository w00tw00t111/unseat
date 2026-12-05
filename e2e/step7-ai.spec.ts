// Step 7: the AI pipeline, end to end, with the keyless mock provider
// (serve.mjs sets AI_PROVIDER=mock, so no real AI key is ever used).
//
// 1. A how-to email is answered by the AI on its own, citing a published
//    knowledge base article with a public /help link, and the ticket resolves.
// 2. A broken-laptop email is triaged (category, priority, the AI-filled
//    "Device type" field) and handed to a person with a draft in the reply box.
//
// Specs share one database and run in file order, so the setup below works on
// a fresh install and after other specs have already created the admin.

import { expect, test, type Browser, type Page } from "@playwright/test";
import { ensureAdmin, ORG } from "./fixtures";

const SUPPORT = ORG.supportAddress;

test.describe.configure({ mode: "serial" });

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await ensureAdmin(page);
  await ensureDeviceTypeField(page);
  await ensurePasswordArticle(page);
  await turnOnAutoSend(page);
});

test.afterAll(async () => {
  await page?.close();
});

test("a how-to email gets an AI answer that cites a public help article, and the ticket resolves", async ({ browser }) => {
  const number = await sendEmail({
    from: { address: "jordan@northwind.example", name: "Jordan Lee" },
    subject: "Locked out: how do I reset my password?",
    text: "Hi, I forgot my password and cannot sign in on my phone. How do I reset it?\n\nThanks, Jordan",
  });

  const header = await openTicketWhenAiIsDone(page, number, "reply");
  await expect(header.getByText("Resolved", { exact: true })).toBeVisible();
  await expect(header.getByText("AI resolved", { exact: true })).toBeVisible();
  await expect(header.getByText("Access", { exact: true })).toBeVisible();

  // The AI's public reply: plain text, ending with a Sources line.
  const reply = page.getByRole("article", { name: "Message from AI" });
  await expect(reply).toBeVisible();
  const body = await reply.innerText();
  const link = /- Reset your password: (http:\/\/localhost:\d+\/help\/[0-9a-f-]{36})/.exec(body)?.[1];
  expect(link, `Sources line with a /help link in:\n${body}`).toBeTruthy();
  expect(body).not.toMatch(/\*\*|\]\(/);

  // The customer can open the cited article without signing in.
  await expectPublicArticle(browser, link!, "Reset your password");
});

test("a broken-laptop email is triaged, fills the AI field, and leaves a draft for an agent", async () => {
  const number = await sendEmail({
    from: { address: "priya@northwind.example", name: "Priya Shah" },
    subject: "Cracked laptop screen",
    text: "I dropped my laptop this morning and the screen is cracked. I cannot work until it is fixed.\n\nPriya",
  });

  const header = await openTicketWhenAiIsDone(page, number, "draft");
  await expect(header.getByText("New", { exact: true })).toBeVisible();
  await expect(header.getByText("High", { exact: true })).toBeVisible();
  await expect(header.getByText("Hardware", { exact: true })).toBeVisible();
  await expect(header.getByTitle("Device type")).toContainText("Laptop");
  await expect(page.getByRole("region", { name: "AI summary" })).toBeVisible();

  // Nothing went to the customer; the draft waits in the reply box.
  await expect(page.getByRole("article", { name: "Message from AI" })).toHaveCount(0);
  const replyBox = page.getByRole("region", { name: "Write a reply" }).getByRole("textbox").first();
  await expect(replyBox).toContainText("member of the IT team will follow up");
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * The Device type dropdown, with "AI can fill" on. Sample data creates it
 * (seedDemoFields); on an install without sample data it's added through
 * Settings > Fields, the way an admin would.
 */
async function ensureDeviceTypeField(p: Page) {
  await p.goto("/settings/fields");
  await expect(p.getByRole("heading", { name: "Ticket fields" })).toBeVisible();
  if (await p.getByRole("button", { name: "Edit Device type" }).count()) return;

  await p.getByRole("button", { name: "Add field" }).click();
  const dialog = p.getByRole("dialog", { name: "Add a field" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: "Name" }).fill("Device type");
  await dialog.getByRole("textbox", { name: "Helps the AI fill this field" }).fill("The kind of device the problem is on.");
  await dialog.getByRole("textbox", { name: "Option 1" }).fill("Laptop");
  await dialog.getByRole("textbox", { name: "Option 2" }).fill("Phone");
  await dialog.getByRole("button", { name: "Add option" }).click();
  await dialog.getByRole("textbox", { name: "Option 3" }).fill("Printer");
  await expect(dialog.getByRole("switch", { name: "AI can fill" })).toBeChecked();
  await dialog.getByRole("button", { name: "Add field" }).click();
  await expect(dialog).toBeHidden();
  await expect(p.getByRole("status").filter({ hasText: 'Added "Device type"' })).toBeVisible();
}

/** The published article the AI should cite. Sample data has it; otherwise it's written through the KB editor. */
async function ensurePasswordArticle(p: Page) {
  await p.goto("/kb?q=reset+password");
  const existing = p.getByRole("link", { name: /Reset your password/ });
  await expect(p.getByRole("heading", { level: 1 })).toBeVisible();
  if (await existing.count()) return;

  await p.goto("/kb/new");
  await p.getByRole("textbox", { name: "Title" }).fill("Reset your password");
  await p
    .getByRole("textbox", { name: "Article body (Markdown)" })
    .fill("If you forgot your password:\n\n1. Go to the Acme sign-in page and click **Forgot password**.\n2. Enter your work email address.\n3. Choose a new password.");
  await p.getByText("Draft", { exact: true }).click();
  await expect(p.getByRole("switch")).toBeChecked();
  await p.getByRole("button", { name: "Create article" }).click();
  await expect(p).toHaveURL(/\/kb\/[0-9a-f-]{36}/);
}

/** Lets the AI send answers by itself (Settings > AI), if it isn't already on. */
async function turnOnAutoSend(p: Page) {
  await p.goto("/settings/ai");
  const toggle = p.getByRole("switch", { name: /Let the AI send answers by itself/ });
  if (await toggle.isChecked()) return;
  // The switch is a visually hidden checkbox; its label is what people click.
  await p.getByText("Let the AI send answers by itself").click();
  await expect(toggle).toBeChecked();
  await p.getByRole("button", { name: "Save AI settings" }).click();
  await expect(p.getByText("AI settings saved.")).toBeVisible();
}

/** Delivers an email through the dev inbound route, like Resend's webhook would. Returns the ticket number. */
async function sendEmail(email: { from: { address: string; name: string }; subject: string; text: string }) {
  const response = await page.request.post("/api/dev/inbound", { data: { ...email, to: SUPPORT } });
  expect(response.ok(), await response.text()).toBe(true);
  const result = (await response.json()) as { status: string; ticketNumber: number; createdTicket: boolean };
  expect(result).toMatchObject({ status: "stored", createdTicket: true });
  return result.ticketNumber;
}

/**
 * The pipeline runs in the background after the email is stored, so reload
 * the ticket until the AI's last output is on the page (its public reply, or
 * its draft), then return the header.
 */
async function openTicketWhenAiIsDone(p: Page, number: number, lastOutput: "reply" | "draft") {
  await expect(async () => {
    await p.goto(`/tickets/${number}`);
    const done =
      lastOutput === "reply" ? p.getByRole("article", { name: "Message from AI" }) : p.getByText("Draft · only agents see this");
    await expect(done).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  return p.locator("header").filter({ has: p.getByRole("heading", { level: 1 }) });
}

/** Opens a /help link in a fresh, signed-out browser context. */
async function expectPublicArticle(browser: Browser, url: string, title: string) {
  const context = await browser.newContext();
  try {
    const visitor = await context.newPage();
    const response = await visitor.goto(url);
    expect(response?.status()).toBe(200);
    await expect(visitor.getByRole("heading", { level: 1, name: title })).toBeVisible();
  } finally {
    await context.close();
  }
}
