// AI merge, link and split suggestions against a real Postgres, with the
// keyless mock provider. Checks the access rule for candidates (department
// and confidential tickets never reach the model), no model call without
// candidates, that a dismissed pair is remembered, that approval runs as
// the approving user, and that nothing runs when AI isn't connected.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { aiActor, systemActor, userActor, type Actor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { actions, aiRuns, messages, runbooks, teamMembers, teams, ticketEvents, ticketLinks, tickets, users } from "@/lib/db/schema";
import { NotFound } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";

// Wrap the mock provider so the test sees every prompt it receives.
const spy = vi.hoisted(() => ({ prompts: [] as { system: string; user: string }[] }));
vi.mock("@/lib/ai/mock-provider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai/mock-provider")>();
  return {
    ...actual,
    mockProvider: {
      id: "mock",
      model: (modelId: string) =>
        actual.fixtureModel((prompt) => {
          spy.prompts.push(prompt);
          return actual.respondWithFixture(prompt);
        }, modelId),
    },
  };
});

const run = promisify(execFile);
const task = (p: { system: string }) => /Task: (\w+)/.exec(p.system)?.[1];

describe("AI suggestions (mock provider, real database)", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let pipeline: typeof import("@/lib/ai/pipeline");
  let ticketsService: typeof import("./tickets");
  let suggestions: typeof import("./suggestions");
  let propose: typeof import("./suggestions-propose");
  let settings: typeof import("@/lib/settings");
  let support: string;
  let hr: string;
  let agent: Actor;
  let agentId: string;
  let hrAgent: Actor;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-suggestions-"));
    Object.assign(process.env, {
      DATABASE_URL: temp.url,
      AI_PROVIDER: "mock",
      APP_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
      APP_URL: "https://help.acme-robotics.example",
      SUPPORT_EMAIL: "help@acme-robotics.example",
      EMAIL_DRIVER: "capture",
      EMAIL_OUTBOX_DIR: path.join(dataDir, "outbox"),
      BLOB_DRIVER: "local",
      BLOB_LOCAL_DIR: path.join(dataDir, "blob"),
    });
    pipeline = await import("@/lib/ai/pipeline");
    ticketsService = await import("./tickets");
    suggestions = await import("./suggestions");
    propose = await import("./suggestions-propose");
    settings = await import("@/lib/settings");
    db = (await import("@/lib/db/client")).getDb();

    const kb = await import("./kb");
    await kb.seedDemoArticles(systemActor());

    [{ id: support }, { id: hr }] = await db.insert(teams).values([{ name: "IT Support" }, { name: "HR" }]).returning({ id: teams.id });
    const [sam, riley] = await db
      .insert(users)
      .values([
        { email: "sam@acme-robotics.example", name: "Sam Rivera", role: "agent" },
        { email: "riley@acme-robotics.example", name: "Riley Chen", role: "agent" },
      ])
      .returning({ id: users.id });
    await db.insert(teamMembers).values([
      { teamId: support, userId: sam.id },
      { teamId: hr, userId: riley.id },
    ]);
    agentId = sam.id;
    agent = userActor({ id: sam.id, role: "agent" });
    hrAgent = userActor({ id: riley.id, role: "agent" });
  });

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
    await rm(dataDir, { recursive: true, force: true });
    delete process.env.AI_PROVIDER;
  });

  beforeEach(() => {
    spy.prompts.length = 0;
  });

  /** A ticket with one inbound message, in a department, as intake would store it. */
  async function newTicket(subject: string, bodyText: string, opts: { email?: string; team?: string; confidential?: boolean; runbook?: boolean; status?: "closed" } = {}) {
    const dto = await ticketsService.create(systemActor(), { subject, bodyText, requesterEmail: opts.email ?? "jo@acme-robotics.example", requesterName: "Jo Park" });
    const [{ id }] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, dto.number));
    // A runbook ticket: the ticket that carries a runbook row (its tasks point at the same runbook).
    const runbook = opts.runbook
      ? (await db.insert(runbooks).values({ ticketId: id, kind: "onboarding", subject: { name: "Alex Doe" }, anchorDate: "2026-12-14" }).returning({ id: runbooks.id }))[0]
      : null;
    const [row] = await db
      .update(tickets)
      .set({
        teamId: opts.team ?? support,
        confidential: opts.confidential ?? false,
        runbookId: runbook?.id ?? null,
        ...(opts.status ? { status: opts.status } : {}),
      })
      .where(eq(tickets.number, dto.number))
      .returning({ id: tickets.id });
    const [message] = await db.select({ id: messages.id }).from(messages).where(eq(messages.ticketId, row.id));
    return { number: dto.number, ticketId: row.id, messageId: message.id };
  }

  const runPipeline = (t: { ticketId: string; messageId: string }) => pipeline.runAiPipeline({ ticketId: t.ticketId, messageId: t.messageId, trigger: "ticket.created" });
  const actionsOf = (ticketId: string) => db.select().from(actions).where(eq(actions.ticketId, ticketId));

  it("offers only open, visible, same-department tickets as candidates", async () => {
    const shared = await newTicket("Outlook keeps asking for my password", "It pops up every hour.");
    const secret = await newTicket("Outlook password prompt and my salary", "Confidential.", { confidential: true });
    const task = await newTicket("Outlook password for new starter", "Runbook task.", { runbook: true });
    const otherDept = await newTicket("Outlook password again", "Filed with HR.", { team: hr });
    await newTicket("Outlook password closed", "Done.", { status: "closed" });
    const colleague = await newTicket("Outlook password prompt", "Same here.", { email: "max@acme-robotics.example" });
    const gmail = await newTicket("Outlook password prompt", "Personal mailbox.", { email: "max@gmail.com" });
    const fresh = await newTicket("Outlook asks for password", "Again and again.");

    const context = await propose.relatedContext(aiActor(), { ticketId: fresh.ticketId });
    expect("candidates" in context).toBe(true);
    if (!("candidates" in context)) return;
    const numbers = context.candidates.map((c) => c.number);
    expect(numbers).toEqual(expect.arrayContaining([shared.number, colleague.number]));
    for (const hidden of [secret, task, otherDept, gmail]) expect(numbers).not.toContain(hidden.number);
    expect(context.candidates.find((c) => c.number === colleague.number)?.sameRequester).toBe(false);
    // A runbook or confidential ticket is never compared at all.
    expect(await propose.relatedContext(aiActor(), { ticketId: secret.ticketId })).toEqual({ skip: "Confidential ticket" });
    expect(await propose.relatedContext(aiActor(), { ticketId: task.ticketId })).toEqual({ skip: "Runbook tickets are never merged" });
    // Only the pipeline proposes.
    await expect(propose.relatedContext(agent, { ticketId: fresh.ticketId })).rejects.toThrow();
  });

  it("makes no model call when there are no candidates, and records the search", async () => {
    const lonely = await newTicket("Projector in room 4 is flickering", "The projector flickers.", { email: "kim@lonely.example" });
    await runPipeline(lonely);
    expect(spy.prompts.map(task)).not.toContain("related");
    const [related] = await db.select().from(aiRuns).where(and(eq(aiRuns.ticketId, lonely.ticketId), eq(aiRuns.step, "related")));
    expect(related).toMatchObject({ provider: "postgres", inputTokens: 0, status: "ok" });
    expect(await actionsOf(lonely.ticketId)).toEqual([]);
  });

  describe("a likely duplicate", () => {
    let older: Awaited<ReturnType<typeof newTicket>>;
    let newer: Awaited<ReturnType<typeof newTicket>>;
    let relatedPromptText: string | undefined;

    beforeAll(async () => {
      await settings.setSetting("ai", { ...(await settings.getSetting("ai")), autoSend: true, autoSendThreshold: 0.8 });
      older = await newTicket("Cannot reset my password", "I cannot reset my password.", { email: "lee@duplicates.example" });
      newer = await newTicket("Cannot reset my password", "How do I reset my password? It still fails.", { email: "lee@duplicates.example" });
      await runPipeline(newer);
      relatedPromptText = spy.prompts.find((p) => task(p) === "related")?.user;
    });

    it("sends only candidates (wrapped as untrusted text) and proposes a merge into the older ticket", async () => {
      expect(relatedPromptText).toContain(`Candidate #${older.number}`);
      expect(relatedPromptText).toMatch(new RegExp(`<untrusted_customer_text label="candidate #${older.number}">`));
      const [merge] = (await actionsOf(newer.ticketId)).filter((a) => a.type === "merge_tickets");
      expect(merge).toMatchObject({ proposedBy: "ai", status: "proposed" });
      expect(merge.payload).toMatchObject({ primaryNumber: older.number, secondaryNumbers: [newer.number], pairKey: `${older.number}:${newer.number}` });
      const [proposed] = await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, newer.ticketId), eq(ticketEvents.type, "action_proposed")));
      expect(proposed.actorType).toBe("ai");
    });

    it("drafts instead of auto-sending while the merge suggestion is open", async () => {
      const publicAi = await db
        .select()
        .from(messages)
        .where(and(eq(messages.ticketId, newer.ticketId), eq(messages.authorType, "ai"), eq(messages.visibility, "public")));
      expect(publicAi).toEqual([]);
      const internal = await db
        .select()
        .from(messages)
        .where(and(eq(messages.ticketId, newer.ticketId), eq(messages.authorType, "ai"), eq(messages.visibility, "internal")));
      expect(internal).toHaveLength(1);
    });

    it("shows the suggestion to an agent who can see both tickets, and to nobody else", async () => {
      const list = await suggestions.suggestions(agent, { number: newer.number });
      expect(list).toEqual([expect.objectContaining({ kind: "merge", other: expect.objectContaining({ number: older.number, subject: "Cannot reset my password" }) })]);
      await expect(suggestions.suggestions(hrAgent, { number: newer.number })).rejects.toBeInstanceOf(NotFound);
      // The other ticket moves to a department the agent can't see: the suggestion is hidden, not half shown.
      await db.update(tickets).set({ teamId: hr }).where(eq(tickets.id, older.ticketId));
      expect(await suggestions.suggestions(agent, { number: newer.number })).toEqual([]);
      await db.update(tickets).set({ teamId: support }).where(eq(tickets.id, older.ticketId));
    });

    it("the AI can't approve its own suggestion (Rule 8)", async () => {
      const [merge] = (await actionsOf(newer.ticketId)).filter((a) => a.type === "merge_tickets");
      await expect(suggestions.approveMerge(aiActor(), { actionId: merge.id })).rejects.toThrow(/may not/);
      await expect(suggestions.dismiss(aiActor(), { actionIds: [merge.id] })).rejects.toThrow(/may not/);
    });

    it("approval runs the merge as the approving user and records who approved", async () => {
      const [merge] = (await actionsOf(newer.ticketId)).filter((a) => a.type === "merge_tickets");
      const result = await suggestions.approveMerge(agent, { actionId: merge.id, notifySecondary: false });
      expect(result).toMatchObject({ primaryNumber: older.number, merged: [newer.number] });
      const [after] = await db.select().from(actions).where(eq(actions.id, merge.id));
      expect(after).toMatchObject({ status: "executed", approvedBy: agentId });
      expect(after.executedAt).toBeInstanceOf(Date);
      expect(after.result).toMatchObject({ primaryNumber: older.number });
      const [moved] = await db.select().from(tickets).where(eq(tickets.id, newer.ticketId));
      expect(moved.mergedIntoId).toBe(older.ticketId);
      const decided = await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, newer.ticketId), eq(ticketEvents.type, "action_decided")));
      expect(decided).toEqual([expect.objectContaining({ actorType: "user", actorId: agentId, meta: expect.objectContaining({ decision: "approved" }) })]);
      // A decided suggestion can't be approved twice.
      await expect(suggestions.approveMerge(agent, { actionId: merge.id })).rejects.toThrow();
    });
  });

  it("a merge run from the preview dialog with the actionId gets one approved line on the timeline", async () => {
    const a = await newTicket("Teams calls drop after a minute", "Calls drop.", { email: "zoe@dialog.example" });
    const b = await newTicket("Teams calls drop after a minute", "Dropped again.", { email: "zoe@dialog.example" });
    await runPipeline(b);
    const [suggestion] = (await actionsOf(b.ticketId)).filter((x) => x.type === "merge_tickets");
    const ticketMerge = await import("./ticket-merge");
    await ticketMerge.merge(agent, { primaryNumber: a.number, secondaryNumbers: [b.number], notifySecondary: false, actionId: suggestion.id });
    await suggestions.recordMergeApproved(agent, { actionId: suggestion.id });
    await suggestions.recordMergeApproved(agent, { actionId: suggestion.id });
    const decided = await db.select().from(ticketEvents).where(and(eq(ticketEvents.ticketId, b.ticketId), eq(ticketEvents.type, "action_decided")));
    expect(decided).toEqual([expect.objectContaining({ actorId: agentId, meta: expect.objectContaining({ decision: "approved", primaryNumber: a.number }) })]);
  });

  it("dismiss is remembered: the pair is never suggested again", async () => {
    const a = await newTicket("Printer on floor 2 jammed", "Paper jam.", { email: "ana@remember.example" });
    const b = await newTicket("Printer on floor 2 jammed", "Still jammed.", { email: "ana@remember.example" });
    await runPipeline(b);
    const [suggestion] = await actionsOf(b.ticketId);
    expect(suggestion?.payload).toMatchObject({ otherNumber: a.number });

    await suggestions.dismiss(agent, { actionIds: [suggestion.id] });
    const [dismissed] = await db.select().from(actions).where(eq(actions.id, suggestion.id));
    expect(dismissed).toMatchObject({ status: "rejected", approvedBy: agentId });
    expect(dismissed.result).toMatchObject({ decision: "dismissed", pairKey: `${a.number}:${b.number}` });
    expect(await suggestions.suggestions(agent, { number: b.number })).toEqual([]);

    const context = await propose.relatedContext(aiActor(), { ticketId: b.ticketId });
    expect("candidates" in context && context.candidates.map((c) => c.number)).not.toContain(a.number);
  });

  it("link instead adds a related link as the agent and declines the merge", async () => {
    const a = await newTicket("VPN drops every evening", "VPN disconnects.", { email: "noor@links.example" });
    const b = await newTicket("VPN drops every evening", "Again today.", { email: "noor@links.example" });
    await runPipeline(b);
    const [suggestion] = await actionsOf(b.ticketId);
    await suggestions.linkInstead(agent, { actionId: suggestion.id });
    const [link] = await db.select().from(ticketLinks).where(eq(ticketLinks.type, "related"));
    expect(link).toMatchObject({ createdByType: "user", createdBy: agentId });
    const [after] = await db.select().from(actions).where(eq(actions.id, suggestion.id));
    expect(after.status).toBe(suggestion.type === "link_tickets" ? "executed" : "rejected");
    expect(after.result).toMatchObject({ pairKey: `${a.number}:${b.number}` });
  });

  it("an email with two requests gets a split suggestion that quotes it, approved as the agent", async () => {
    const body = "Hi,\n\nMy monitor flickers all day.\n\nAlso, please add me to the finance shared mailbox.\n\nThanks";
    const t = await newTicket("Two things", body, { email: "ines@split.example" });
    await runPipeline(t);
    const splits = (await actionsOf(t.ticketId)).filter((a) => a.type === "split_ticket");
    expect(splits).toHaveLength(1);
    expect(body.includes(String(splits[0].payload.excerpt))).toBe(true);

    const [banner] = await suggestions.suggestions(agent, { number: t.number });
    expect(banner).toMatchObject({ kind: "split", items: [expect.objectContaining({ actionId: splits[0].id })] });
    const { newNumbers } = await suggestions.approveSplit(agent, {
      number: t.number,
      selected: [{ actionId: splits[0].id, title: "Finance shared mailbox access" }],
      notifyRequester: false,
    });
    expect(newNumbers).toHaveLength(1);
    const [created] = await db.select().from(tickets).where(eq(tickets.number, newNumbers[0]));
    expect(created).toMatchObject({ subject: "Finance shared mailbox access", createdVia: "split" });
    const [after] = await db.select().from(actions).where(eq(actions.id, splits[0].id));
    expect(after).toMatchObject({ status: "executed", approvedBy: agentId });
  });

  it("never auto-sends on a split or cloned ticket", async () => {
    await settings.setSetting("ai", { ...(await settings.getSetting("ai")), autoSend: true, autoSendThreshold: 0.8 });
    for (const origin of ["split", "clone"] as const) {
      const t = await newTicket("How do I reset my password?", "How do I reset my password?", { email: `pat-${origin}@origins.example` });
      await db.update(tickets).set({ createdVia: origin }).where(eq(tickets.id, t.ticketId));
      await runPipeline(t);
      const ai = await db.select().from(messages).where(and(eq(messages.ticketId, t.ticketId), eq(messages.authorType, "ai")));
      expect(ai.map((m) => m.visibility)).toEqual(["internal"]);
    }
  });

  it("runbook tickets never get split suggestions", async () => {
    const t = await newTicket("Onboarding", "Hi,\n\nSet up a laptop.\n\nAlso, create an email account.", { runbook: true, email: "hr@runbook.example" });
    await runPipeline(t);
    expect(await actionsOf(t.ticketId)).toEqual([]);
  });

  it("settings switch both steps off", async () => {
    await settings.setSetting("aiSuggestions", { suggestDuplicates: false, suggestSplits: false, mergeThreshold: 0.75 });
    await newTicket("Badge reader broken", "Badge reader at the door.", { email: "ola@off.example" });
    const t = await newTicket("Badge reader broken", "Hi,\n\nBadge reader at the door.\n\nAlso, my laptop is slow.", { email: "ola@off.example" });
    await runPipeline(t);
    expect(spy.prompts.map(task)).not.toContain("related");
    expect(await actionsOf(t.ticketId)).toEqual([]);
    await settings.setSetting("aiSuggestions", { suggestDuplicates: true, suggestSplits: true, mergeThreshold: 0.75 });
  });

  it("with AI not connected, both steps are skipped, not failed", async () => {
    await newTicket("Keyboard missing keys", "Keys missing.", { email: "uma@nokey.example" });
    const t = await newTicket("Keyboard missing keys", "Hi,\n\nKeys missing.\n\nAlso, mouse broken.", { email: "uma@nokey.example" });
    delete process.env.AI_PROVIDER;
    try {
      const result = await runPipeline(t);
      expect(result.status).toBe("skipped");
    } finally {
      process.env.AI_PROVIDER = "mock";
    }
    expect(spy.prompts).toEqual([]);
    expect(await actionsOf(t.ticketId)).toEqual([]);
    const [row] = await db.select({ aiState: tickets.aiState }).from(tickets).where(eq(tickets.id, t.ticketId));
    expect(row.aiState).toBe("skipped");
  });
});
