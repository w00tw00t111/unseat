// Merge, split, clone, links and recipients, end to end:
// 1. Two tickets from different people are merged from the inbox list,
//    through the preview. The notice goes only to the merged ticket's
//    requester, in their own email thread.
// 2. The merged ticket shows where it went and is read-only.
// 3. Its requester replies in their old thread: the reply lands on the
//    primary.
// 4. Unmerge puts the merged ticket back on its own.
// 5. A message is split into a new ticket, then a text excerpt.
// 6. A ticket is cloned for two people at once.
// 7. A related link (shown on both tickets), and an extra reply recipient
//    added and removed.
// 8. The AI (the keyless mock provider, serve.mjs sets AI_PROVIDER=mock)
//    suggests duplicates: one is merged through "Review merge", another is
//    dismissed.
// 9. The AI settings' suggestion switches.
//
// Background work (notices, the AI pipeline) is driven by calling the sweep
// and by polling the database, never by sleeping.

import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { readOutbox } from "@/lib/adapters/email/capture";
import { ORG, OUTBOX, ensureAdmin } from "./fixtures";

test.describe.configure({ mode: "serial" });

// Short and unique per run: it keeps addresses apart without crowding the screenshots.
const RUN = Date.now().toString(36).slice(-6);
const CRON_SECRET = "e2e-only-cron-secret";
// Different organizations, so the duplicate check (same person or same domain) leaves them apart.
const PRIYA = { name: "Priya Nair", address: `priya.${RUN}@contoso-print.example` };
const OMAR = { name: "Omar Haddad", address: `omar.${RUN}@fabrikam-works.example` };
const LINA = { name: "Lina Berg", address: `lina.${RUN}@tailspin-air.example` };
const JANE = { name: "Jane Cooper", address: `jane.${RUN}@wingtip-toys.example` };
const KEN = { name: "Ken Adams", address: `ken.${RUN}@litware-labs.example` };
const CLONE_FOR = [
  { name: "Ravi Shah", address: `ravi.${RUN}@tailspin-air.example` },
  { name: "Mei Lin", address: `mei.${RUN}@tailspin-air.example` },
];
const EXTRA = { name: "Sofia Diaz", address: `sofia.${RUN}@tailspin-air.example` };

// The app's own database for this run (serve.mjs names it after the port).
const appDb = (() => {
  const url = new URL(process.env.E2E_DATABASE_URL!);
  url.pathname = `/unseat_e2e_${process.env.E2E_PORT || 3100}`;
  return postgres(url.toString(), { max: 1, onnotice: () => {} });
})();
test.afterAll(() => appDb.end());

// ---------------------------------------------------------------------------
// Helpers

async function sweep(page: Page) {
  const response = await page.request.post("/api/internal/sweep", { headers: { Authorization: `Bearer ${CRON_SECRET}` } });
  expect(response.ok(), await response.text()).toBe(true);
}

/** A new email to the help desk; returns the ticket it landed on, once its workflows and the (mock) AI have finished. */
async function email(
  page: Page,
  from: { name: string; address: string },
  subject: string,
  text: string,
  headers: { messageId?: string; inReplyTo?: string; references?: string[] } = {},
): Promise<number> {
  const [{ since }] = await appDb`select clock_timestamp() as since`;
  const response = await page.request.post("/api/dev/inbound", {
    data: { from, to: ORG.supportAddress, subject, text, ...headers },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const number = ((await response.json()) as { ticketNumber: number }).ticketNumber;
  // This email's background job (workflows, then the AI) has run, and nothing else is pending for the ticket.
  await expect
    .poll(
      async () => {
        const [row] = await appDb`
          select count(*) filter (where j.created_at >= ${since})::int as ran,
                 count(*) filter (where j.status in ('pending', 'running'))::int as busy
          from jobs j join tickets t on t.id::text = j.payload->>'ticketId'
          where t.number = ${number} and j.type = 'ticket.process'`;
        return row.ran > 0 && row.busy === 0;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  await expect.poll(async () => (await appDb`select ai_state from tickets where number = ${number}`)[0]?.ai_state).not.toMatch(/^(pending|running)$/);
  return number;
}

async function ticket(number: number) {
  const [row] = await appDb`
    select t.id, t.status, t.created_via, t.merged_into_id, m.number as merged_into_number, u.email as requester
    from tickets t left join tickets m on m.id = t.merged_into_id join users u on u.id = t.requester_id
    where t.number = ${number}`;
  return row;
}

async function messageCount(number: number): Promise<number> {
  const [row] = await appDb`select count(*)::int as n from messages m join tickets t on t.id = m.ticket_id where t.number = ${number}`;
  return row.n as number;
}

async function mailTo(address: string) {
  return (await readOutbox(OUTBOX)).filter((m) => m.to.some((t) => t.address.toLowerCase() === address.toLowerCase()));
}

/** Light and dark screenshots, once colour transitions have settled. */
async function screenshots(page: Page, name: string, target?: ReturnType<Page["locator"]>, pad = 0) {
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    // Finite transitions only: a looping indicator (a pulse) never "finishes".
    await expect
      .poll(() =>
        page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity).length),
      )
      .toBe(0);
    const path = `docs/screenshots/step17-${name}-${theme}.png`;
    if (target && pad) {
      // A margin around the element, so a border or a legend on the edge isn't cut off.
      const box = (await target.boundingBox())!;
      await page.screenshot({ path, clip: { x: box.x - pad, y: box.y - pad, width: box.width + 2 * pad, height: box.height + 2 * pad } });
    } else if (target) await target.screenshot({ path });
    else await page.screenshot({ path });
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

/** Selects `phrase` inside an element, the way an agent drags over text. */
async function selectText(page: Page, container: ReturnType<Page["locator"]>, phrase: string) {
  const found = await container.evaluate((el, wanted) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(wanted) ?? -1;
      if (at >= 0) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + wanted.length);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        return true;
      }
    }
    return false;
  }, phrase);
  expect(found, `"${phrase}" on the page`).toBe(true);
}

const article = (page: Page, text: string) => page.locator("article").filter({ hasText: text });

/** The page fits the window: nothing (a long address, say) pushes it into scrolling sideways. */
async function expectNoSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

// ---------------------------------------------------------------------------
// Shared state, in story order

let admin: Page;
const n = { primary: 0, secondary: 0, vpn: 0, splitMessage: 0, splitExcerpt: 0, dupOld: 0, dupNew: 0, dismissOld: 0, dismissNew: 0 };
const SECONDARY_MESSAGE_ID = `<omar-first-${RUN}@fabrikam-works.example>`;

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext()).newPage();
  await admin.setViewportSize({ width: 1280, height: 1100 });
  await ensureAdmin(admin);
});

test("two tickets are merged from the inbox through the preview, and only the merged requester is told", async () => {
  n.primary = await email(admin, PRIYA, `Kestrel printer offline on floor 3`, "The floor 3 printer shows offline for everyone.");
  n.secondary = await email(admin, OMAR, `Kestrel printer queue stuck`, "My print jobs sit in the queue and never print.", {
    messageId: SECONDARY_MESSAGE_ID,
  });
  // Omar got the usual acknowledgement, so there is an email thread for the notice to join.
  await sweep(admin);
  await expect.poll(async () => (await mailTo(OMAR.address)).filter((m) => m.subject.includes(`[#${n.secondary}]`)).length).toBeGreaterThan(0);
  const priyaBefore = (await mailTo(PRIYA.address)).length;
  const omarBefore = (await mailTo(OMAR.address)).length;

  await admin.goto("/tickets?view=all");
  await admin.getByRole("searchbox", { name: "Search tickets" }).fill("Kestrel");
  await admin.getByRole("searchbox", { name: "Search tickets" }).press("Enter");
  await expect(admin).toHaveURL(/search=Kestrel/);
  const list = admin.getByRole("list", { name: "Tickets" });
  await list.getByRole("checkbox", { name: `Select #${n.secondary} ` }).check();
  const selected = admin.getByRole("region", { name: "Selected tickets" });
  await expect(selected).toContainText("Select one more to merge.");
  await list.getByRole("checkbox", { name: `Select #${n.primary} ` }).check();
  await selected.getByRole("button", { name: "Merge 2 tickets" }).click();

  const dialog = admin.getByRole("dialog").filter({ hasText: "Review the merge" });
  // The oldest is the suggested primary.
  const confirm = dialog.getByRole("button", { name: `Merge 2 tickets into #${n.primary}` });
  await expect(confirm).toBeEnabled();
  await expect(dialog.getByRole("radio", { name: new RegExp(`#${n.primary}`) })).toBeChecked();
  await expect(dialog).toContainText(new RegExp(`\\d+ messages and 0 files move to #${n.primary}`));
  const notice = dialog.getByRole("checkbox", { name: new RegExp(`^Tell ${OMAR.name} their request is now on #${n.primary}`) });
  await expect(notice).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: new RegExp(`^Tell ${PRIYA.name}`) })).not.toBeChecked();
  await expect(dialog).toContainText(`To ${OMAR.address}:`);
  await screenshots(admin, "merge-preview", dialog);

  await confirm.click();
  await expect(admin).toHaveURL(new RegExp(`/tickets/${n.primary}$`));
  await expect.poll(async () => (await ticket(n.secondary)).merged_into_number).toBe(n.primary);
  expect((await ticket(n.secondary)).status).toBe("closed");
  expect(await messageCount(n.primary)).toBeGreaterThanOrEqual(2);
  // Omar's first message now shows on the primary, marked where it came from.
  await expect(article(admin, "never print").getByText(`from #${n.secondary}`)).toBeVisible();

  // The notice: one email to Omar, from the primary, threaded into his own conversation. Nothing to Priya.
  await sweep(admin);
  const notices = async () => (await mailTo(OMAR.address)).slice(omarBefore).filter((m) => m.subject.includes(`[#${n.primary}]`));
  await expect.poll(async () => (await notices()).length).toBe(1);
  const [sent] = await notices();
  expect(sent.to.map((t) => t.address.toLowerCase())).toEqual([OMAR.address.toLowerCase()]);
  expect(sent.cc ?? []).toHaveLength(0);
  expect(sent.inReplyTo).toBeTruthy();
  expect(sent.text).toContain(`#${n.primary}`);
  expect((await mailTo(PRIYA.address)).length).toBe(priyaBefore);
});

test("the merged ticket shows where it went and is read-only", async () => {
  await admin.goto(`/tickets/${n.secondary}`);
  const banner = admin.getByRole("note").filter({ hasText: "Merged into" });
  await expect(banner).toContainText(`Merged into #${n.primary}`);
  await expect(banner).toContainText("this ticket is read-only");
  await expect(banner.getByRole("link", { name: new RegExp(`^#${n.primary} `) })).toBeVisible();
  await expect(banner.getByRole("button", { name: "Unmerge" })).toBeVisible();
  // No composer, locked fields, no new links or recipients.
  await expect(admin.getByRole("region", { name: "Write a reply" })).toHaveCount(0);
  await expect(admin.getByRole("combobox", { name: "Status", exact: true })).toBeDisabled();
  await expect(admin.getByRole("button", { name: "Add recipient" })).toHaveCount(0);
  await expect(admin.getByRole("button", { name: "Link a ticket" })).toHaveCount(0);
  await expectNoSidewaysScroll(admin);
  await screenshots(admin, "merged-banner", admin.locator("main"));

  // The inbox marks it too.
  await admin.goto("/tickets?view=all&search=Kestrel");
  await admin.getByRole("combobox", { name: "Status", exact: true }).selectOption("closed");
  await expect(admin.getByRole("list", { name: "Tickets" }).getByRole("listitem").filter({ hasText: `Kestrel printer queue stuck` })).toContainText("Merged");
});

test("replies to the merged ticket's old email thread land on the primary", async () => {
  const before = await messageCount(n.primary);
  // A reply to his first email: that message moved with the merge, so the headers find the primary directly.
  const byHeaders = await email(admin, OMAR, `Re: Kestrel printer queue stuck`, "Still stuck this morning, two jobs waiting.", {
    inReplyTo: SECONDARY_MESSAGE_ID,
    references: [SECONDARY_MESSAGE_ID],
  });
  expect(byHeaders).toBe(n.primary);
  // A reply with only the old ticket's [#n] token follows the merge pointer, and says so.
  const byToken = await email(admin, OMAR, `Re: Kestrel printer queue stuck [#${n.secondary}]`, "Now a third job is waiting too.");
  expect(byToken).toBe(n.primary);
  expect(await messageCount(n.primary)).toBeGreaterThanOrEqual(before + 2);
  const [event] = await appDb`
    select e.meta from ticket_events e join tickets t on t.id = e.ticket_id join messages m on m.id::text = e.meta->>'messageId'
    where t.number = ${n.primary} and e.type = 'message_added' and m.body_text like '%third job is waiting%'`;
  expect(Number(event?.meta.redirectedFrom)).toBe(n.secondary);
  await admin.goto(`/tickets/${n.primary}`);
  await expect(article(admin, "two jobs waiting")).toBeVisible();
  await expect(article(admin, "third job is waiting")).toBeVisible();
});

test("unmerge puts the merged ticket back on its own, and later replies stay on the primary", async () => {
  await admin.goto(`/tickets/${n.secondary}`);
  await admin.getByRole("note").getByRole("button", { name: "Unmerge" }).click();
  const dialog = admin.getByRole("dialog").filter({ hasText: `Unmerge #${n.secondary}` });
  await expect(dialog).toContainText(`move back to #${n.secondary}`);
  await dialog.getByRole("button", { name: `Unmerge #${n.secondary}` }).click();
  await expect(dialog).toBeHidden();

  await expect.poll(async () => (await ticket(n.secondary)).merged_into_id).toBeNull();
  expect((await ticket(n.secondary)).status).not.toBe("closed");
  await admin.reload();
  await expect(admin.getByRole("note").filter({ hasText: "Merged into" })).toHaveCount(0);
  await expect(admin.getByRole("region", { name: "Write a reply" })).toBeVisible();
  await expect(article(admin, "never print")).toBeVisible();
  // Replies that arrived after the merge stay where they landed.
  await admin.goto(`/tickets/${n.primary}`);
  await expect(article(admin, "two jobs waiting")).toBeVisible();
  await expect(article(admin, "third job is waiting")).toBeVisible();
  await expect(article(admin, "never print")).toHaveCount(0);
});

test("a message is split into a new ticket, then a text excerpt", async () => {
  const firstId = `<lina-first-${RUN}@tailspin-air.example>`;
  n.vpn = await email(
    admin,
    LINA,
    `VPN drops every hour`,
    "The VPN disconnects every hour on my laptop.\n\nThe badge reader at the side door ignores my card since Monday.",
    { messageId: firstId },
  );
  await email(admin, LINA, `Re: VPN drops every hour [#${n.vpn}]`, "My second monitor flickers when the laptop is docked.", {
    inReplyTo: firstId,
    references: [firstId],
  });
  await admin.goto(`/tickets/${n.vpn}`);

  // Split the reply out through its message menu.
  const reply = article(admin, "second monitor flickers");
  await reply.getByRole("button", { name: /^More for the message from/ }).click();
  await admin.getByRole("menuitem", { name: "Split into new ticket" }).click();
  const dialog = admin.getByRole("dialog", { name: "Split this message into a new ticket" });
  await dialog.getByRole("textbox", { name: "Subject", exact: true }).fill(`Monitor flickers when docked`);
  await expect(dialog.getByRole("textbox", { name: "Requester", exact: true })).toHaveValue(LINA.address);
  await screenshots(admin, "split-dialog", dialog);
  await dialog.getByRole("button", { name: "Open new ticket" }).click();
  const done = admin.getByRole("status").filter({ has: admin.getByRole("link", { name: /^Open #\d+$/ }) });
  await expect(done).toBeVisible();
  n.splitMessage = Number((await done.getByRole("link").innerText()).replace(/\D/g, ""));
  expect((await ticket(n.splitMessage)).created_via).toBe("split");
  await expect(article(admin, "second monitor flickers")).toHaveCount(0);
  const [{ moved }] = await appDb`
    select count(*)::int as moved from messages m join tickets t on t.id = m.ticket_id
    where t.number = ${n.splitMessage} and m.body_text like '%second monitor flickers%'`;
  expect(moved).toBe(1);
  const [link] = await appDb`
    select l.type from ticket_links l join tickets s on s.id = l.source_id join tickets t on t.id = l.target_id
    where s.number = ${n.splitMessage} and t.number = ${n.vpn} and l.removed_at is null`;
  expect(link?.type).toBe("split_from");

  // Split an excerpt: select the second request inside the first email.
  await admin.goto(`/tickets/${n.vpn}`);
  const excerpt = "The badge reader at the side door ignores my card since Monday.";
  const body = admin.locator("[data-split-message]").filter({ hasText: excerpt });
  await selectText(admin, body, excerpt);
  const splitSelection = admin.getByRole("button", { name: "Split selection into new ticket" });
  await expect(splitSelection).toBeVisible();
  await screenshots(admin, "split-selection");
  await splitSelection.click();
  const excerptDialog = admin.getByRole("dialog", { name: "Split the selection into a new ticket" });
  await expect(excerptDialog.locator("blockquote")).toHaveText(excerpt);
  await excerptDialog.getByRole("textbox", { name: "Subject", exact: true }).fill(`Badge reader ignores card`);
  await excerptDialog.getByRole("button", { name: "Open new ticket" }).click();
  await expect(done).toBeVisible();
  n.splitExcerpt = Number((await done.getByRole("link").innerText()).replace(/\D/g, ""));
  expect(n.splitExcerpt).not.toBe(n.splitMessage);
  expect((await ticket(n.splitExcerpt)).created_via).toBe("split");
  // The original email is untouched; the new ticket quotes it word for word, with no Message-ID.
  await expect(article(admin, excerpt)).toBeVisible();
  const [copy] = await appDb`
    select m.body_text, m.email_message_id from messages m join tickets t on t.id = m.ticket_id
    where t.number = ${n.splitExcerpt} and m.direction = 'in' order by m.created_at limit 1`;
  expect(copy.body_text.trim()).toBe(excerpt);
  expect(copy.email_message_id).toBeNull();
});

test("a ticket is cloned for two people at once", async () => {
  await admin.goto(`/tickets/${n.vpn}`);
  await admin.getByRole("button", { name: `More actions for ticket #${n.vpn}` }).click();
  await admin.getByRole("menuitem", { name: "Clone…" }).click();
  const dialog = admin.getByRole("dialog", { name: `Clone #${n.vpn}` });
  await expect(dialog.getByLabel("Requester email for copy 1")).toHaveValue(LINA.address);
  await dialog.getByLabel("Requester email for copy 1").fill(CLONE_FOR[0].address);
  await dialog.getByRole("button", { name: "Add a copy for someone else" }).click();
  await dialog.getByLabel("Requester email for copy 2").fill(CLONE_FOR[1].address);
  await expect(dialog.getByLabel("Subject for copy 2")).toHaveValue(`Copy of VPN drops every hour`);
  await screenshots(admin, "clone-dialog", dialog);
  await dialog.getByRole("button", { name: "Create 2 tickets" }).click();
  const opened = dialog.getByRole("link", { name: /^Open #\d+$/ });
  await expect(opened).toHaveCount(2);
  const numbers = (await opened.allInnerTexts()).map((t) => Number(t.replace(/\D/g, "")));
  const requesters = await Promise.all(numbers.map(async (num) => (await ticket(num)).requester));
  expect(requesters.sort()).toEqual(CLONE_FOR.map((p) => p.address).sort());
  for (const num of numbers) {
    expect((await ticket(num)).created_via).toBe("clone");
    const [link] = await appDb`
      select l.type from ticket_links l join tickets s on s.id = l.source_id join tickets t on t.id = l.target_id
      where s.number = ${num} and t.number = ${n.vpn} and l.removed_at is null`;
    expect(link?.type).toBe("cloned_from");
  }
  await dialog.getByRole("button", { name: "Done" }).click();
});

test("a related link shows on both tickets; an extra recipient is added and removed", async () => {
  await admin.goto(`/tickets/${n.vpn}`);
  const links = admin.getByRole("region", { name: "Links" });
  await links.getByRole("button", { name: "Link a ticket" }).click();
  const dialog = admin.getByRole("dialog", { name: `Link #${n.vpn} to a ticket` });
  await dialog.getByLabel("Ticket number").fill(String(n.primary));
  await dialog.getByRole("radio", { name: /^Related/ }).check();
  await dialog.getByRole("button", { name: "Link ticket" }).click();
  await expect(dialog).toBeHidden();
  await expect(links).toContainText("Related");
  await expect(links.getByRole("link", { name: new RegExp(`#${n.primary}`) })).toBeVisible();

  const recipients = admin.getByRole("region", { name: "Recipients" });
  await recipients.getByRole("button", { name: "Add recipient" }).click();
  await recipients.getByLabel("Email").fill(EXTRA.address);
  await recipients.getByLabel("Name (optional)").fill(EXTRA.name);
  await recipients.getByRole("button", { name: "Add recipient" }).click();
  const who = recipients.getByRole("list", { name: "Who gets public replies" });
  await expect(who).toContainText(EXTRA.name);
  await expectNoSidewaysScroll(admin);
  await screenshots(admin, "links-recipients", admin.locator("div").filter({ has: recipients }).filter({ has: links }).last(), 12);

  await recipients.getByRole("button", { name: `Stop sending replies to ${EXTRA.name}` }).click();
  await expect(who).not.toContainText(EXTRA.name);
  const [row] = await appDb`
    select r.removed_at from ticket_recipients r join tickets t on t.id = r.ticket_id where t.number = ${n.vpn} and r.address = ${EXTRA.address}`;
  expect(row.removed_at).not.toBeNull();

  // The link is stored once and listed on the other ticket too.
  await admin.goto(`/tickets/${n.primary}`);
  await expect(admin.getByRole("region", { name: "Links" }).getByRole("link", { name: new RegExp(`#${n.vpn}`) })).toBeVisible();
});

test("the AI suggests a duplicate, and Review merge merges it", async () => {
  n.dupOld = await email(admin, JANE, `Outlook keeps asking for my password`, "Outlook asks for my password every few minutes.");
  n.dupNew = await email(admin, JANE, `Outlook keeps asking for password again`, "It is asking for the password again, all morning.");
  await expect
    .poll(async () => (await appDb`select count(*)::int as c from actions a join tickets t on t.id = a.ticket_id where t.number = ${n.dupNew} and a.type = 'merge_tickets' and a.status = 'proposed'`)[0].c)
    .toBe(1);

  await admin.goto(`/tickets/${n.dupNew}`);
  const banner = admin.getByRole("region", { name: "Possible duplicate" });
  await expect(banner).toContainText(`Looks like a duplicate of #${n.dupOld}`);
  await expect(banner).toContainText("Reason:");
  await screenshots(admin, "ai-duplicate-banner", banner);
  await banner.getByRole("button", { name: "Review merge" }).click();
  const dialog = admin.getByRole("dialog").filter({ hasText: "Review the merge" });
  const confirm = dialog.getByRole("button", { name: `Merge 2 tickets into #${n.dupOld}` });
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(admin).toHaveURL(new RegExp(`/tickets/${n.dupOld}$`));
  await expect.poll(async () => (await ticket(n.dupNew)).merged_into_number).toBe(n.dupOld);
  const [action] = await appDb`select a.status, a.approved_by from actions a join tickets t on t.id = a.ticket_id where t.number = ${n.dupNew} and a.type = 'merge_tickets'`;
  expect(action.status).toBe("executed");
  expect(action.approved_by).not.toBeNull();
});

test("a dismissed duplicate suggestion goes away and stays away", async () => {
  n.dismissOld = await email(admin, KEN, `Shared drive mapping fails at login`, "The S: drive doesn't map when I sign in.");
  n.dismissNew = await email(admin, KEN, `Shared drive mapping fails at login again`, "Same thing today, no S: drive.");
  const proposed = async (status: string) =>
    (await appDb`select count(*)::int as c from actions a join tickets t on t.id = a.ticket_id where t.number = ${n.dismissNew} and a.type = 'merge_tickets' and a.status = ${status}`)[0].c;
  await expect.poll(() => proposed("proposed")).toBe(1);

  await admin.goto(`/tickets/${n.dismissNew}`);
  const banner = admin.getByRole("region", { name: "Possible duplicate" });
  await expect(banner).toContainText(`#${n.dismissOld}`);
  await banner.getByRole("button", { name: "Dismiss" }).click();
  await expect(banner).toHaveCount(0);
  expect(await proposed("rejected")).toBe(1);
  await admin.reload();
  await expect(admin.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(admin.getByRole("region", { name: "Possible duplicate" })).toHaveCount(0);
  // Nothing was merged.
  expect((await ticket(n.dismissNew)).merged_into_id).toBeNull();
});

test("AI settings have the two suggestion switches and the merge threshold", async () => {
  await admin.goto("/settings/ai");
  const suggestions = admin.getByRole("group", { name: "Suggestions" });
  await expect(suggestions.getByRole("checkbox", { name: /Suggest likely duplicates/ }).or(suggestions.getByRole("switch", { name: /Suggest likely duplicates/ }))).toBeChecked();
  await expect(
    suggestions.getByRole("checkbox", { name: /Suggest splitting emails/ }).or(suggestions.getByRole("switch", { name: /Suggest splitting emails/ })),
  ).toBeChecked();
  await expect(suggestions.getByRole("slider", { name: "Merge threshold" })).toHaveValue("0.75");
  await suggestions.scrollIntoViewIfNeeded();
  await screenshots(admin, "ai-suggestion-settings", suggestions, 12);
});
