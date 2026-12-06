// The agent-facing AI helpers ("Summarize" and "Improve reply") against a real
// Postgres, with the keyless mock provider. They must return text only:
// nothing stored on the ticket, nothing sent, one ai_runs row with counts.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { aiActor, systemActor, userActor, workflowActor, type Actor } from "@/lib/auth/actor";
import type { Db } from "@/lib/db/client";
import { aiRuns, jobs, messages, teamMembers, teams, ticketEvents, tickets, users } from "@/lib/db/schema";
import { createTempDatabase } from "@/test/temp-database";

// Wrap the mock provider so the test can read every prompt it receives and
// make a call fail on purpose.
const spy = vi.hoisted(() => ({ prompts: [] as { system: string; user: string }[], failWith: null as string | null }));
vi.mock("@/lib/ai/mock-provider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai/mock-provider")>();
  return {
    ...actual,
    mockProvider: {
      id: "mock",
      model: (modelId: string) =>
        actual.fixtureModel((prompt) => {
          spy.prompts.push(prompt);
          if (spy.failWith) throw new Error(spy.failWith);
          return actual.respondWithFixture(prompt);
        }, modelId),
    },
  };
});

const run = promisify(execFile);

describe("AI helpers for agents (summarize, improve reply)", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let dataDir: string;
  let db: Db;
  let ai: typeof import("./ai");
  let agent: Actor;
  let requester: Actor;
  let number: number;
  let ticketId: string;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    dataDir = await mkdtemp(path.join(os.tmpdir(), "unseat-ai-helpers-"));
    Object.assign(process.env, {
      DATABASE_URL: temp.url,
      AI_PROVIDER: "mock",
      APP_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
      SUPPORT_EMAIL: "help@acme-robotics.example",
      EMAIL_DRIVER: "capture",
      EMAIL_OUTBOX_DIR: path.join(dataDir, "outbox"),
      BLOB_DRIVER: "local",
      BLOB_LOCAL_DIR: path.join(dataDir, "blob"),
    });
    ai = await import("./ai");
    const ticketsService = await import("./tickets");
    db = (await import("@/lib/db/client")).getDb();

    const [sam] = await db
      .insert(users)
      .values({ email: "sam@acme-robotics.example", name: "Sam Rivera", role: "agent" })
      .returning({ id: users.id });
    agent = userActor({ id: sam.id, role: "agent" });
    // Agents see only their departments' tickets: Sam works in the default one, where new tickets land.
    const [desk] = await db.select({ id: teams.id }).from(teams).where(eq(teams.isDefault, true));
    await db.insert(teamMembers).values({ teamId: desk.id, userId: sam.id });

    const created = await ticketsService.create(systemActor(), {
      subject: "VPN keeps dropping",
      bodyText: "My VPN disconnects every ten minutes when I work from home. It started on Monday.",
      requesterEmail: "jordan@customer.example",
      requesterName: "Jordan Lee",
    });
    number = created.number;
    const [row] = await db.select({ id: tickets.id, requesterId: tickets.requesterId }).from(tickets).where(eq(tickets.number, number));
    ticketId = row.id;
    requester = userActor({ id: row.requesterId, role: "requester" });
    await ticketsService.addNote(agent, { number, bodyText: "SECRET-INTERNAL-NOTE: check the firewall change from Friday." });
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
    spy.failWith = null;
    process.env.AI_PROVIDER = "mock";
  });

  /** Everything a helper must never change. */
  async function ticketFootprint() {
    const [ticket] = await db.select().from(tickets).where(eq(tickets.id, ticketId));
    const msgs = await db.select({ id: messages.id }).from(messages).where(eq(messages.ticketId, ticketId));
    const events = await db.select({ id: ticketEvents.id }).from(ticketEvents).where(eq(ticketEvents.ticketId, ticketId));
    const queued = await db.select({ id: jobs.id }).from(jobs);
    return { updatedAt: ticket.updatedAt.toISOString(), summary: ticket.summary, messages: msgs.length, events: events.length, jobs: queued.length };
  }

  async function runs(step: string) {
    return db.select().from(aiRuns).where(eq(aiRuns.step, step));
  }

  it("summarizes the thread for an agent without changing the ticket", async () => {
    const before = await ticketFootprint();
    const { summary } = await ai.summarizeThread(agent, { number });

    expect(summary).toContain("VPN disconnects every ten minutes");
    expect(await ticketFootprint()).toEqual(before);

    const [row] = await runs("summary_on_demand");
    expect(row).toMatchObject({ ticketId, provider: "mock", model: "mock-model", status: "ok", inputSummary: "thread: 1 messages" });
    expect(row.output).toEqual({ chars: summary.length, requestedBy: agent.id });
    expect(row.inputTokens).toBeGreaterThan(0);
  });

  it("improves an agent's draft, returns it, and stores none of the text", async () => {
    const before = await ticketFootprint();
    const draft = "please restart the vpn client and tell me if it still drops";
    const { reply } = await ai.improveReply(agent, { number, draft });

    expect(reply).toContain("Please restart the vpn client");
    expect(await ticketFootprint()).toEqual(before);

    const [row] = await runs("improve_reply");
    expect(row.status).toBe("ok");
    expect(row.inputSummary).toBe(`thread: 1 messages, draft: ${draft.length} chars`);
    // Privacy: neither the draft nor the reply is kept in ai_runs.
    const stored = JSON.stringify(row);
    expect(stored).not.toContain("restart the vpn");
    expect(stored).not.toContain("VPN disconnects");
  });

  it("never sends internal notes to the model; the email stays in the untrusted block", async () => {
    await ai.summarizeThread(agent, { number });
    await ai.improveReply(agent, { number, draft: "Try reconnecting." });
    expect(spy.prompts).toHaveLength(2);
    for (const prompt of spy.prompts) {
      expect(prompt.user).not.toContain("SECRET-INTERNAL-NOTE");
      expect(prompt.user).toMatch(/<untrusted_customer_text[^>]*>[\s\S]*VPN disconnects[\s\S]*<\/untrusted_customer_text>/);
    }
  });

  it("refuses requesters, the AI itself and workflows", async () => {
    await expect(ai.summarizeThread(requester, { number })).rejects.toMatchObject({ name: "Forbidden" });
    await expect(ai.improveReply(requester, { number, draft: "hi" })).rejects.toMatchObject({ name: "Forbidden" });
    await expect(ai.summarizeThread(aiActor(), { number })).rejects.toMatchObject({ name: "Forbidden" });
    await expect(ai.improveReply(workflowActor("00000000-0000-4000-8000-000000000000"), { number, draft: "hi" })).rejects.toMatchObject({
      name: "Forbidden",
    });
    expect(spy.prompts).toHaveLength(0);
  });

  it("rejects bad input and unknown tickets", async () => {
    await expect(ai.improveReply(agent, { number, draft: "   " })).rejects.toMatchObject({ name: "ValidationFailed" });
    await expect(ai.summarizeThread(agent, { number: 999_999 })).rejects.toMatchObject({ name: "NotFound" });
  });

  it("says AI isn't connected when there is no model", async () => {
    delete process.env.AI_PROVIDER;
    await expect(ai.summarizeThread(agent, { number })).rejects.toMatchObject({ name: "Conflict", message: expect.stringContaining("AI isn't connected") });
  });

  it("logs a failed call with the key redacted, then throws", async () => {
    spy.failWith = "401 invalid key sk-ant-abcdefghijklmnop";
    await expect(ai.summarizeThread(agent, { number })).rejects.toThrow("The AI request failed: 401 invalid key [key]");
    const failed = (await runs("summary_on_demand")).find((r) => r.status === "error");
    expect(failed?.error).toBe("401 invalid key [key]");
    expect(failed?.output).toEqual({ requestedBy: agent.id });
  });
});
