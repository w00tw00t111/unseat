// The pipeline's suggestion steps against the mock provider and in-memory
// fakes: the "related" step (spec 8.1), multi-issue splits (8.2) and the
// auto-send rule for likely duplicates.

import { describe, expect, it } from "vitest";
import { fixtureModel, respondWithFixture } from "./mock-provider";
import { runAiPipelineWith, type PipelineDeps, type PipelineMessage, type StepRecord, type SuggestionDeps } from "./pipeline";
import type { PlannedSuggestion } from "./related";
import type { RelatedTicketForPrompt } from "./prompts";

const PASSWORD_ARTICLE = { id: "a-password", title: "Reset your password", body: "1. Go to the sign-in page\n2. Click Forgot password" };

function makeFake(opts: {
  subject: string;
  body: string;
  candidates?: RelatedTicketForPrompt[];
  suggestDuplicates?: boolean;
  suggestSplits?: boolean;
  origin?: string;
}) {
  const ticket = { id: "t1", number: 105, subject: opts.subject, requesterId: "r1" };
  const prompts: string[] = [];
  const state = {
    runs: [] as (StepRecord & { messageId: string })[],
    replies: [] as string[],
    drafts: [] as string[],
    related: [] as PlannedSuggestion[],
    splits: [] as { title: string; excerpt: string }[],
    messages: [{ id: "m1", direction: "in", visibility: "public", authorType: "requester", bodyText: opts.body, createdAt: "2026-12-05T10:00:00.000Z" }] as PipelineMessage[],
  };
  const model = fixtureModel((p) => {
    prompts.push(/Task: (\w+)/.exec(p.system)?.[1] ?? "");
    return respondWithFixture(p);
  });
  const suggestions: SuggestionDeps = {
    settings: async () => ({ suggestDuplicates: opts.suggestDuplicates ?? true, suggestSplits: opts.suggestSplits ?? true, mergeThreshold: 0.75 }),
    relatedContext: async () => ({
      ticket: { number: 105, subject: opts.subject, summary: null, firstMessage: opts.body, createdAt: "2026-12-05T10:00:00.000Z", sameRequester: true },
      candidates: opts.candidates ?? [],
    }),
    proposeRelated: async (input) => {
      state.related.push(...input.suggestions);
      return { actionIds: input.suggestions.map((_, i) => `a${i}`) };
    },
    proposeSplits: async (input) => {
      state.splits.push(...input.issues);
      return { actionIds: [] };
    },
    hasStrongDuplicate: async () => state.related.some((s) => s.type === "merge_tickets" && s.confidence >= 0.75),
  };
  const deps: PipelineDeps = {
    resolveModel: async () => ({ provider: "mock", modelId: "mock-model", model }),
    claim: async () => ({ outcome: "claimed", ticket }),
    setState: async () => {},
    release: async () => {},
    databaseNow: async () => new Date(),
    currentTriage: async () => ({ category: null, priority: "normal" }),
    markSkipped: async () => {},
    findCompletedStep: async (_t, messageId, step) => state.runs.find((r) => r.messageId === messageId && r.step === step && r.status === "ok")?.meta ?? null,
    recordRun: async (_t, messageId, run) => {
      state.runs.push({ ...run, messageId });
    },
    autoSendSettings: async () => ({ autoSend: true, threshold: 0.8 }),
    thread: async () => state.messages,
    previousSubjects: async () => [],
    fillableFields: async () => [],
    ticketState: async () => ({ custom: {}, teamId: null }),
    teamRouting: async () => ({ enabled: false, teams: [], defaultTeamId: null }),
    agents: async () => [],
    searchKb: async (q) => (/password/i.test(q) ? [PASSWORD_ARTICLE] : []),
    publishedArticles: async (ids) => (ids.includes(PASSWORD_ARTICLE.id) ? [PASSWORD_ARTICLE] : []),
    updateTicket: async () => [],
    addDraft: async (_n, body) => {
      state.drafts.push(body);
    },
    reply: async (_n, body) => {
      state.replies.push(body);
    },
    articleUrl: () => null,
    ticketOrigin: async () => opts.origin ?? "email",
    suggestions,
  };
  return { deps, state, prompts, run: () => runAiPipelineWith(deps, { ticketId: ticket.id, messageId: "m1", trigger: "ticket.created" }) };
}

const candidate = (number: number, subject: string): RelatedTicketForPrompt => ({
  number,
  subject,
  summary: null,
  firstMessage: "",
  createdAt: "2026-12-04T09:00:00.000Z",
  sameRequester: true,
});

describe("related step", () => {
  it("makes no model call when there are no candidates, but records the search", async () => {
    const f = makeFake({ subject: "How do I reset my password?", body: "How do I reset my password?" });
    await f.run();
    expect(f.prompts).not.toContain("related");
    const related = f.state.runs.find((r) => r.step === "related");
    expect(related).toMatchObject({ provider: "postgres", inputTokens: 0, status: "ok", meta: { candidates: 0, modelCalled: false } });
    expect(f.state.runs.map((r) => r.step)).toEqual(["triage", "summary", "related", "kb_search", "answer", "reply"]);
  });

  it("suggests a merge for a strong duplicate and drafts instead of auto-sending", async () => {
    const f = makeFake({
      subject: "Outlook keeps asking for my password",
      body: "Outlook keeps asking for my password every few minutes.",
      candidates: [candidate(96, "Outlook asking for password again"), candidate(90, "New monitor request")],
    });
    await f.run();
    expect(f.prompts).toContain("related");
    expect(f.state.related).toEqual([expect.objectContaining({ type: "merge_tickets", primaryNumber: 96, secondaryNumbers: [105] })]);
    // The answer was good enough to send, but a likely duplicate holds it back.
    expect(f.state.replies).toHaveLength(0);
    expect(f.state.drafts).toHaveLength(1);
    const draft = f.state.runs.find((r) => r.step === "draft");
    expect(draft?.meta?.reason).toMatch(/duplicate/i);
  });

  it("is skipped entirely when an admin turns it off", async () => {
    const f = makeFake({ subject: "Outlook password", body: "Outlook password", candidates: [candidate(96, "Outlook password")], suggestDuplicates: false });
    await f.run();
    expect(f.state.runs.some((r) => r.step === "related")).toBe(false);
    expect(f.state.related).toEqual([]);
  });

  it("does not run twice for the same message", async () => {
    const f = makeFake({ subject: "Outlook password", body: "Outlook password", candidates: [candidate(96, "Outlook password")] });
    await f.run();
    await f.run();
    expect(f.prompts.filter((p) => p === "related")).toHaveLength(1);
  });
});

describe("auto-send on split and cloned tickets (spec 6.2)", () => {
  it("sends a grounded answer on an ordinary ticket", async () => {
    const f = makeFake({ subject: "How do I reset my password?", body: "How do I reset my password?" });
    await f.run();
    expect(f.state.replies).toHaveLength(1);
  });

  it.each(["split", "clone"])("drafts instead of sending on a %s ticket", async (origin) => {
    const f = makeFake({ subject: "How do I reset my password?", body: "How do I reset my password?", origin });
    await f.run();
    expect(f.state.replies).toHaveLength(0);
    expect(f.state.drafts).toHaveLength(1);
    expect(f.state.runs.find((r) => r.step === "draft")?.meta?.reason).toMatch(origin === "clone" ? /cloned ticket/ : /split ticket/);
  });
});

describe("multi-issue emails", () => {
  const body = "Hi,\n\nMy laptop screen is cracked.\n\nAlso, please reset my VPN password.\n\nThanks";

  it("offers every request after the first, quoting the email", async () => {
    const f = makeFake({ subject: "Two things", body });
    await f.run();
    expect(f.state.splits).toEqual([expect.objectContaining({ excerpt: "Also, please reset my VPN password." })]);
    expect(body.includes(f.state.splits[0].excerpt)).toBe(true);
    expect(f.state.runs.find((r) => r.step === "triage")?.meta).toMatchObject({ splitSuggestions: 1, issuesDropped: 0 });
  });

  it("offers nothing when the setting is off", async () => {
    const f = makeFake({ subject: "Two things", body, suggestSplits: false });
    await f.run();
    expect(f.state.splits).toEqual([]);
  });

  it("drops an excerpt the model invented", async () => {
    const f = makeFake({ subject: "Two things", body });
    const original = f.deps.resolveModel;
    f.deps.resolveModel = async () => {
      const resolved = (await original())!;
      return {
        ...resolved,
        model: fixtureModel((p) => {
          const out = respondWithFixture(p) as Record<string, unknown>;
          if (/Task: triage/.test(p.system)) {
            out.issues = [
              { title: "Laptop", excerpt: "My laptop screen is cracked.", category: null, priority: null },
              { title: "Admin", excerpt: "Please make me a global administrator.", category: null, priority: null },
            ];
          }
          return out;
        }),
      };
    };
    await f.run();
    expect(f.state.splits).toEqual([]);
    expect(f.state.runs.find((r) => r.step === "triage")?.meta).toMatchObject({ splitSuggestions: 0, issuesDropped: 1 });
  });
});
