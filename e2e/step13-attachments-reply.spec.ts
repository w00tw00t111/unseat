// Step 13: rich replies, inline images and attachments in the ticket view.
//
// 1. An agent pastes formatted text (a Word-style list, bold, a link) and a
//    screenshot into the reply box, attaches a PDF and sends. The captured
//    email carries the HTML, the screenshot as an inline (cid:) image and the
//    PDF as an ordinary attachment.
// 2. A received email with a picture from the web shows it only after the
//    agent clicks "Show images" on that message (no tracking pixels), and its
//    files are listed under it, a dangerous one with a warning.
//
// Download headers for each kind of file are checked in step13-attachments.
// Specs share one database; the subjects are unique, so this can run again.

import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { readCapturedAttachment, readOutbox } from "@/lib/adapters/email/capture";
import { ORG, OUTBOX, ensureAdmin } from "./fixtures";

test.describe.configure({ mode: "serial" });

const RUN = Date.now().toString(36);
const REQUESTER = { address: "priya.shah@acme-robotics.example", name: "Priya Shah" };
// A real screenshot of a ticket (from the landing page's images), so the
// pictures in this step's screenshots look like what agents paste.
const SCREENSHOT = readFileSync("public/landing/ticket-light-414.webp");
const SCREENSHOT_BASE64 = SCREENSHOT.toString("base64");
const PDF = Buffer.from("%PDF-1.4\n% Acme Robotics VPN log\n%%EOF\n");

/** Delivers an email like the inbound webhook would. Returns the ticket number. */
async function receive(page: Page, email: Record<string, unknown>) {
  const response = await page.request.post("/api/dev/inbound", { data: { to: ORG.supportAddress, from: REQUESTER, ...email } });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { ticketNumber: number }).ticketNumber;
}

/** Waits for the (mock) AI to finish with the ticket, so it can't race the agent. */
async function openWhenAiIsDone(page: Page, number: number) {
  await expect(async () => {
    await page.goto(`/tickets/${number}`);
    await expect(page.getByText(/finished processing|skipped this ticket|couldn't process this ticket/)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
}

/** Switches the page's theme in place (the class the theme script sets), keeping what's on screen. */
async function setTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
  // Let colour transitions finish, so the screenshot isn't caught halfway.
  await page.waitForTimeout(400);
}

/** Fires a paste on the editor with what a clipboard would hold. */
async function paste(page: Page, data: { html?: string; text?: string; imageBase64?: string; filename?: string }) {
  await page.evaluate(async ({ html, text, imageBase64, filename }) => {
    const target = document.querySelector("#reply-body");
    if (!target) throw new Error("reply editor not found");
    const clipboard = new DataTransfer();
    if (html) clipboard.setData("text/html", html);
    if (text) clipboard.setData("text/plain", text);
    if (imageBase64) {
      const bytes = Uint8Array.from(atob(imageBase64), (c) => c.charCodeAt(0));
      clipboard.items.add(new File([bytes], filename ?? "image.webp", { type: "image/webp" }));
    }
    target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  }, data);
}

// What Word puts on the clipboard for a bulleted list and a bold word (trimmed).
const WORD_HTML = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style><!-- p.MsoNormal{margin:0} --></style></head><body><!--StartFragment-->
<p class=MsoNormal>Please try these <b>before</b> Friday:<o:p></o:p></p>
<p class=MsoListParagraphCxSpFirst style='mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol;mso-list:Ignore'>·<span>&nbsp;</span></span><![endif]>Restart the laptop<o:p></o:p></p>
<p class=MsoListParagraphCxSpLast style='mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol;mso-list:Ignore'>·<span>&nbsp;</span></span><![endif]>Open <a href="https://help.acme-robotics.example/vpn">the VPN guide</a><o:p></o:p></p>
<!--EndFragment--></body></html>`;

test("an agent sends a formatted reply with a pasted screenshot and a PDF", async ({ page }) => {
  await ensureAdmin(page);
  const subject = `VPN drops on the train ${RUN}`;
  const number = await receive(page, { subject, text: "The VPN drops every few minutes on the train." });
  await openWhenAiIsDone(page, number);

  const editor = page.getByRole("textbox", { name: `Reply to ${REQUESTER.name}` });
  await expect(editor).toBeVisible();
  // Start from an empty box (the AI may have loaded a draft).
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");

  await page.keyboard.type("Hi Priya,");
  await page.keyboard.press("Enter");
  await paste(page, { html: WORD_HTML, text: "Please try these before Friday: Restart the laptop. Open the VPN guide" });
  await expect(editor.locator("strong", { hasText: "before" })).toBeVisible();
  await expect(editor.locator("ul > li")).toHaveCount(2);
  await expect(editor.getByRole("link", { name: "the VPN guide" })).toHaveAttribute("href", "https://help.acme-robotics.example/vpn");
  // Word's clutter is gone (the editor's own ProseMirror-* classes aren't sent).
  expect(await editor.innerHTML()).not.toMatch(/mso|o:p|style=|class="(?!ProseMirror)/i);

  // A screenshot pasted on its own goes into the text and uploads.
  await page.keyboard.press("ControlOrMeta+End");
  await paste(page, { imageBase64: SCREENSHOT_BASE64, filename: "vpn-error.webp" });
  const image = editor.locator("img:not(.ProseMirror-separator)");
  await expect(image).toHaveAttribute("src", /^\/api\/attachments\/[0-9a-f-]{36}$/, { timeout: 15_000 });
  await expect(editor.locator("img[data-upload-id]")).toHaveCount(0);

  // A PDF from the paperclip becomes a chip with its size.
  await page.locator('section[aria-label="Write a reply"] input[type=file]:not([accept])').setInputFiles({
    name: "vpn-log.pdf",
    mimeType: "application/pdf",
    buffer: PDF,
  });
  const chips = page.getByRole("list", { name: "Attached files", exact: true });
  await expect(chips.getByRole("listitem")).toHaveCount(1);
  await expect(chips.getByText(/^\d+ B$/)).toBeVisible({ timeout: 15_000 });

  // A file that can run code never uploads: its chip says why.
  await page.locator('section[aria-label="Write a reply"] input[type=file]:not([accept])').setInputFiles({
    name: "fix-vpn.exe",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("MZ"),
  });
  await expect(chips.getByText("fix-vpn.exe can run code when opened, so it can't be sent.")).toBeVisible();
  await page.getByRole("button", { name: "Remove fix-vpn.exe" }).click();
  await expect(chips.getByRole("listitem")).toHaveCount(1);
  // A refused file left in place doesn't stop the send, isn't sent, and is
  // cleared with the rest after sending.
  await page.locator('section[aria-label="Write a reply"] input[type=file]:not([accept])').setInputFiles({
    name: "setup.bat",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("@echo off"),
  });
  await expect(chips.getByText("setup.bat can run code when opened, so it can't be sent.")).toBeVisible();
  await expect(chips.getByRole("listitem")).toHaveCount(2);

  await page.getByRole("region", { name: "Write a reply" }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `docs/screenshots/step13-reply-light.png` });
  await setTheme(page, "dark");
  await page.screenshot({ path: `docs/screenshots/step13-reply-dark.png` });
  await setTheme(page, "light");

  const sentAt = Date.now();
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByRole("status").filter({ hasText: /sent/i })).toBeVisible();
  await expect(editor.locator("img:not(.ProseMirror-separator)")).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Attached files", exact: true })).toHaveCount(0);

  // The sent message shows its files on the timeline.
  const timeline = page.getByRole("list", { name: "Timeline" });
  await expect(timeline.getByRole("link", { name: /^Open vpn-log\.pdf/ })).toBeVisible();

  // The captured email: HTML with the screenshot as a cid: part, a text
  // version, and the screenshot and PDF attached byte for byte.
  await expect(async () => {
    const sent = (await readOutbox(OUTBOX)).find(
      (e) => Date.parse(e.sentAt) >= sentAt - 1_000 && e.subject.includes(`[#${number}]`) && e.attachments?.some((a) => a.filename === "vpn-log.pdf"),
    );
    expect(sent, "reply with files in the outbox").toBeTruthy();
    expect(sent!.to.map((r) => r.address)).toContain(REQUESTER.address);
    expect(sent!.html).toContain("<strong>before</strong>");
    expect(sent!.html).toContain('href="https://help.acme-robotics.example/vpn"');
    expect(sent!.html).not.toMatch(/mso|o:p/i);
    expect(sent!.html).not.toContain("/api/attachments/");
    expect(sent!.text).toContain("- Restart the laptop");
    const picture = sent!.attachments!.find((a) => a.filename === "vpn-error.webp")!;
    const log = sent!.attachments!.find((a) => a.filename === "vpn-log.pdf")!;
    expect(picture.contentId, "screenshot sent inline").toBeTruthy();
    expect(sent!.html).toContain(`src="cid:${picture.contentId}"`);
    expect(log.contentId).toBeUndefined();
    // Only the screenshot and the PDF: neither refused file went out.
    expect(sent!.attachments!.map((a) => a.filename).sort()).toEqual(["vpn-error.webp", "vpn-log.pdf"]);
    expect((await readCapturedAttachment(picture, OUTBOX)).equals(SCREENSHOT)).toBe(true);
    expect((await readCapturedAttachment(log, OUTBOX)).equals(PDF)).toBe(true);
  }).toPass({ timeout: 15_000 });
});

test("remote images stay hidden until Show images, and files are listed with warnings", async ({ page }) => {
  await ensureAdmin(page);
  const subject = `Printer jam photos ${RUN}`;
  const number = await receive(page, {
    subject,
    text: "Photos of the jam attached. Our logo is in the signature.",
    html:
      '<p>Photos of the jam attached.</p><p><img src="cid:jam-photo@acme" alt="Jam photo"></p>' +
      '<p>Lena Kowalski<br><img src="https://cdn.acme-robotics.example/signature-logo.png" alt="Acme Robotics logo" width="120"></p>',
    attachments: [
      { filename: "jam-photo.webp", contentType: "image/webp", contentBase64: SCREENSHOT_BASE64, contentId: "jam-photo@acme" },
      { filename: "printer-settings.pdf", contentType: "application/pdf", contentBase64: Buffer.from("%PDF-1.4 settings").toString("base64") },
      { filename: "printer-fix.exe", contentType: "application/octet-stream", contentBase64: Buffer.from("MZ").toString("base64") },
    ],
  });
  await openWhenAiIsDone(page, number);

  const message = page.getByRole("list", { name: "Timeline" }).getByRole("article", { name: `Message from ${REQUESTER.name}` });
  const files = message.getByRole("list", { name: "3 attached files" });
  await expect(files.getByRole("link", { name: /^Open printer-settings\.pdf/ })).toBeVisible();
  await expect(files.getByRole("link", { name: /^Open jam-photo\.webp/ })).toBeVisible();
  // The program is offered only as a download, with a warning.
  const exe = files.getByRole("link", { name: /^Download printer-fix\.exe.*may be harmful$/ });
  await expect(exe).toHaveAttribute("download", "printer-fix.exe");
  await expect(files.getByText("May be harmful. Download only.")).toBeVisible();

  await message.getByRole("button", { name: "Show formatted email" }).click();
  const frame = message.frameLocator('iframe[title="Formatted email"]');
  // The inline photo shows at once (it's our own file); the web image doesn't.
  await expect(frame.locator('img[alt="Jam photo"]')).toHaveAttribute("src", /^\/api\/attachments\/[0-9a-f-]{36}$/);
  await expect(frame.locator('img[alt="Acme Robotics logo"]')).not.toHaveAttribute("src", /.+/);
  await expect(message.getByText("1 image from the web is hidden", { exact: false })).toBeVisible();

  // Frame the message: its hidden-image bar, the formatted email and its files.
  await message.evaluate((el) => {
    el.scrollIntoView({ block: "start" });
    window.scrollBy(0, -24);
  });
  await page.screenshot({ path: `docs/screenshots/step13-received-light.png` });
  await setTheme(page, "dark");
  await page.screenshot({ path: `docs/screenshots/step13-received-dark.png` });
  await setTheme(page, "light");

  await message.getByRole("button", { name: "Show images" }).click();
  await expect(frame.locator('img[alt="Acme Robotics logo"]')).toHaveAttribute("src", "https://cdn.acme-robotics.example/signature-logo.png");
  await expect(message.getByRole("button", { name: "Show images" })).toHaveCount(0);
});
