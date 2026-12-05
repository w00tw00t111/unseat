// Step 4: an agent works a ticket from new to resolved on one page.
//
// An email arrives through the dev inbound route (like Resend's webhook), the
// agent takes the ticket, adds an internal note with the "n" shortcut, then
// sends a reply with "Resolve ticket" picked next to Send. The reply lands in
// the capture outbox, addressed to the requester with the [#123] token.
//
// Specs share one database and run in file order. ensureAdmin (fixtures.ts)
// creates the helpdesk or signs in, and the subject is unique, so this can
// run any number of times.

import { expect, test, type Page } from "@playwright/test";
import { readOutbox } from "@/lib/adapters/email/capture";
import { ADMIN, ORG, OUTBOX, ensureAdmin } from "./fixtures";

const SUPPORT = ORG.supportAddress;

test.describe.configure({ mode: "serial" });

/** Delivers an email like the inbound webhook would. Returns the new ticket's number. */
async function sendEmail(page: Page, email: { from: { address: string; name: string }; subject: string; text: string }) {
  const response = await page.request.post("/api/dev/inbound", { data: { ...email, to: SUPPORT } });
  expect(response.ok(), await response.text()).toBe(true);
  const result = (await response.json()) as { status: string; ticketNumber: number; createdTicket: boolean };
  expect(result).toMatchObject({ status: "stored", createdTicket: true });
  return result.ticketNumber;
}

/**
 * The AI pipeline (mock provider in e2e) runs in the background after an
 * email arrives and may change the ticket. Wait until it has finished, so it
 * can't race the agent's own changes.
 */
async function openTicketWhenAiIsDone(page: Page, number: number) {
  await expect(async () => {
    await page.goto(`/tickets/${number}`);
    await expect(page.getByText(/finished processing|skipped this ticket|couldn't process this ticket/)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
}

test("an agent takes a new ticket, notes it, replies and resolves it without leaving the page", async ({ page }) => {
  await ensureAdmin(page);
  const subject = `Monitor flickers on the left side ${Date.now()}`;
  const number = await sendEmail(page, {
    from: { address: "lena.kowalski@acme-robotics.example", name: "Lena Kowalski" },
    subject,
    text: "Hi, my second monitor flickers on the left side since this morning. I tried another cable.\n\nLena",
  });

  // The inbox lists it.
  await page.goto("/tickets?view=all");
  await expect(page.getByRole("link", { name: new RegExp(subject) })).toBeVisible();

  await openTicketWhenAiIsDone(page, number);
  await expect(page.getByRole("heading", { level: 1, name: subject })).toBeVisible();
  const timeline = page.getByRole("list", { name: "Timeline" });
  await expect(timeline.getByRole("article", { name: "Message from Lena Kowalski" })).toBeVisible();

  // 1. Take it.
  await page.getByRole("button", { name: "Assign to me" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Assigned to you" })).toBeVisible();
  await expect(timeline.getByText("took this ticket")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Assignee" })).toHaveValue(/[0-9a-f-]{36}/);

  // 2. Internal note via the "n" shortcut (focus must be outside any field).
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("n");
  const box = page.getByRole("textbox", { name: "Internal note, only agents see it" });
  await expect(box).toBeFocused();
  await box.fill("Same model as the batch with the faulty panels. Offering a swap.");
  await page.keyboard.press("Control+Enter");
  await expect(timeline.getByRole("article", { name: `Internal note from ${ADMIN.name}` })).toBeVisible();

  // 3. Reply and resolve in one click (the reply replaces any AI draft in the box).
  await page.getByRole("button", { name: /^Reply/ }).click();
  const reply = page.getByRole("textbox", { name: "Reply to Lena Kowalski" });
  const replyText = `Hi Lena, thanks for trying another cable. Bring the monitor to IT on floor 1 and we'll swap it today. (ref ${number})`;
  await reply.fill(replyText);
  await page.getByRole("combobox", { name: "Status after sending" }).selectOption("resolved");
  const sentAt = Date.now();
  await page.getByRole("button", { name: "Send reply" }).click();

  await expect(page.getByRole("status").filter({ hasText: "Reply sent, ticket resolved" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reopen ticket" })).toBeVisible();
  await expect(timeline.getByRole("article", { name: `Message from ${ADMIN.name}` })).toBeVisible();
  await expect(timeline.getByText("changed status from Open to Resolved")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Status", exact: true })).toHaveValue("resolved");

  // 4. The reply went out (after the response, so poll the outbox).
  await expect(async () => {
    const mail = (await readOutbox(OUTBOX)).filter(
      (e) => Date.parse(e.sentAt) >= sentAt - 1_000 && e.to.some((r) => r.address === "lena.kowalski@acme-robotics.example"),
    );
    const sent = mail.find((e) => e.text.includes(`(ref ${number})`));
    expect(sent, "reply in the outbox").toBeTruthy();
    expect(sent!.subject).toContain(`[#${number}]`);
    expect(sent!.from.address).toBe(SUPPORT);
    // An agent's reply isn't automatic mail, so it carries no Auto-Submitted header.
    expect(sent!.autoSubmitted).toBeUndefined();
  }).toPass({ timeout: 15_000 });
});

test("the AI helpers summarize the thread and improve a reply, with Undo", async ({ page }) => {
  await ensureAdmin(page);
  const number = await sendEmail(page, {
    from: { address: "omar@acme-robotics.example", name: "Omar Haddad" },
    subject: `Shared drive is read-only since Friday ${Date.now()}`,
    text: "Since Friday I can open files on the shared drive but not save them. Others in Finance have the same problem.",
  });
  await openTicketWhenAiIsDone(page, number);

  // Summarize: the summary panel shows the AI's answer (nothing is saved).
  await page.getByRole("button", { name: "Summarize thread" }).click();
  const summary = page.getByRole("region", { name: "AI summary" });
  await expect(summary.getByText("Summarizing the thread…")).toHaveCount(0);
  await expect(summary.locator("p").first()).not.toHaveText(/^\s*$/);

  // Improve reply: replaces the box content; Undo puts the agent's words back.
  await page.getByRole("button", { name: /^Reply/ }).click();
  const reply = page.getByRole("textbox", { name: "Reply to Omar Haddad" });
  const draft = "hi omar we r looking at the share perms now";
  await reply.fill(draft);
  await page.getByRole("button", { name: "Improve reply" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Reply improved. Check it before sending." })).toBeVisible();
  // The box is a rich editor (not an input), so its words are checked as text.
  await expect(reply).not.toHaveText(draft);
  await page.getByRole("button", { name: "Undo improvement" }).click();
  await expect(reply).toHaveText(draft);
  await expect(page.getByRole("button", { name: "Improve reply" })).toBeVisible();
});
