// Knowledge base service against a real Postgres: full-text search, draft
// visibility and pagination. Step 6 is done when a plain-language question
// finds the right article.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiActor, systemActor, userActor } from "@/lib/auth/actor";
import { Forbidden, NotFound } from "@/lib/errors";
import { createTempDatabase } from "@/test/temp-database";
import * as kb from "./kb";

const run = promisify(execFile);
const agent = userActor({ id: "00000000-0000-4000-8000-000000000001", role: "agent" });

describe("kb service", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let draftId: string;

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    // getDb() reads DATABASE_URL lazily on first use.
    process.env.DATABASE_URL = temp.url;
    await kb.seedDemoArticles(systemActor());
    const draft = await kb.save(systemActor(), { title: "Draft: new VPN client rollout", bodyMd: "VPN secret plan", published: false });
    draftId = draft.id;
  });

  afterAll(async () => {
    const { closeDb } = await import("@/lib/db/client");
    await closeDb();
    await temp?.drop();
  });

  it("seeds 5 demo articles once, even when called twice", async () => {
    expect((await kb.seedDemoArticles(systemActor())).created).toBe(0);
    const page = await kb.list(agent, { limit: 50 });
    expect(page.items.filter((a) => a.published)).toHaveLength(5);
  });

  it.each([
    ["How do I reset my password?", "Reset your password"],
    ["my VPN keeps dropping when I work from home, what should I do?", "Connect to the VPN from home"],
    ["I got a new phone and need to move my authenticator", "Set up multi-factor authentication (MFA)"],
    ["I spilled coffee on my laptop and now it won't turn on", "Broken or damaged laptop: what to do"],
    ["how can I add the printer on my floor", "Add a shared printer"],
  ])("a plain-language question finds the right article: %s", async (query, title) => {
    const page = await kb.search(aiActor(), { query });
    expect(page.items[0]?.title).toBe(title);
  });

  it("the any-word fallback drops weak matches: the coffee question returns only the laptop article", async () => {
    const page = await kb.search(agent, { query: "I spilled coffee on my laptop and it won't turn on" });
    expect(page.items.map((a) => a.title)).toEqual(["Broken or damaged laptop: what to do"]);
    expect(page.nextCursor).toBeNull();
  });

  it("exact matches are not cut: a word in several articles returns them all", async () => {
    const page = await kb.search(agent, { query: "authenticator" });
    expect(page.items.length).toBeGreaterThan(1);
  });

  it("returns a snippet with match markers", async () => {
    const page = await kb.search(agent, { query: "authenticator" });
    expect(page.items[0].snippet).toContain("[[");
  });

  it("hides drafts from the AI actor in search and get", async () => {
    const ai = await kb.search(aiActor(), { query: "VPN secret plan", publishedOnly: false });
    expect(ai.items.map((a) => a.id)).not.toContain(draftId);
    await expect(kb.get(aiActor(), { id: draftId })).rejects.toBeInstanceOf(NotFound);
    expect(await kb.getPublishedByIds(aiActor(), [draftId, "not-a-uuid"])).toEqual([]);
  });

  it("shows drafts to agents when asked", async () => {
    const page = await kb.search(agent, { query: "VPN secret plan", publishedOnly: false });
    expect(page.items.map((a) => a.id)).toContain(draftId);
    expect((await kb.get(agent, { id: draftId })).published).toBe(false);
  });

  it("only lets KB writers save", async () => {
    await expect(kb.save(aiActor(), { title: "x", bodyMd: "y" })).rejects.toBeInstanceOf(Forbidden);
  });

  it("updates an article and keeps it searchable by its new words", async () => {
    await kb.save(agent, { id: draftId, title: "Quantum flux capacitor guide", bodyMd: "Calibrate the flux.", published: true });
    const page = await kb.search(aiActor(), { query: "flux capacitor" });
    expect(page.items[0].id).toBe(draftId);
  });

  it("paginates the list with a cursor and no duplicates", async () => {
    const first = await kb.list(agent, { limit: 4 });
    expect(first.items).toHaveLength(4);
    expect(first.nextCursor).not.toBeNull();
    const second = await kb.list(agent, { limit: 4, cursor: first.nextCursor! });
    const ids = [...first.items, ...second.items].map((a) => a.id);
    expect(new Set(ids).size).toBe(6);
    expect(second.nextCursor).toBeNull();
  });
});
