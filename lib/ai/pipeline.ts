// The AI pipeline (prod Section 10): triage, summary, KB search, answer or
// hand off, draft.
//
// Intake calls runAiPipeline from processTicketJob after workflows run.
//
// Safe to call twice for the same message. Each step records an ai_step event
// tagged with the message id; a retry skips steps that already finished, and
// before writing a reply or draft we check the thread for one the AI already
// wrote. Throwing means "retry later" (intake keeps the job pending).
//
// Rule 8: the model only returns structured objects. This file decides what to
// apply, and applies it as aiActor() through services (see pipeline-deps.ts).
// Rule 9: customer text is wrapped as untrusted data in every prompt.

import { generateText, Output, type LanguageModel } from "ai";
import type { z } from "zod";
import { ValidationFailed } from "@/lib/errors";
import type { RelatedContext, SuggestionSettings } from "@/lib/services/suggestions-propose";
import { decideAutoSend, filterAiCustomValues, filterAiTeam, type FieldDefForGuard, type TeamForGuard } from "./guard";
import { answerPrompt, draftPrompt, relatedPrompt, summaryPrompt, teamTree, triagePrompt, type ArticleForPrompt, type PromptMessage, type ThreadMessage } from "./prompts";
import { toEmailText } from "./plain-text";
import { planSuggestions, type PlannedSuggestion } from "./related";
import { AnswerOutput, DraftOutput, RelatedOutput, SummaryOutput, TriageOutput, type AiRunStep } from "./schemas";
import { issuesToSplit, type AcceptedIssue } from "./split-guard";

export type PipelineTrigger = "ticket.created" | "reply.received";

export type PipelineResult = {
  status: "done" | "skipped" | "busy";
  /** Field keys the AI changed, e.g. ["category", "priority", "custom.device_type"]. */
  changedFields: string[];
};

export type PipelineInput = { ticketId: string; messageId: string; trigger: PipelineTrigger };

// ---------------------------------------------------------------------------
// What the pipeline needs from the rest of the app. The real implementation
// (pipeline-deps.ts) calls services as aiActor(); tests pass fakes.
// ---------------------------------------------------------------------------

export type PipelineMessage = ThreadMessage & {
  id: string;
  visibility: "public" | "internal";
  createdAt: string;
};

export type TicketPatch = {
  category?: string | null;
  priority?: "low" | "normal" | "high" | "urgent";
  summary?: string;
  status?: "resolved";
  custom?: Record<string, unknown>;
  /** Move the ticket to this department (only when an admin allows AI routing). */
  teamId?: string;
};

export type StepRecord = {
  step: AiRunStep;
  provider: string;
  model: string;
  inputSummary: string;
  output: unknown;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  status: "ok" | "error" | "skipped";
  error?: string | null;
  meta?: Record<string, unknown>;
};

export type AiStateValue = "none" | "pending" | "running" | "done" | "failed" | "skipped";

/**
 * Tickets made by splitting or cloning already have an agent involved, so
 * the AI drafts on them and never answers by itself (spec 6.2).
 */
export const NO_AUTO_SEND_ORIGINS: readonly string[] = ["split", "clone"];

/**
 * Merge, link and split suggestions (v1.3). Optional, so a caller without
 * them (older tests, a single workflow step) simply skips those steps. The
 * AI only proposes: each one becomes an actions row a person approves.
 */
export interface SuggestionDeps {
  settings(): Promise<SuggestionSettings>;
  /** The new ticket and up to 8 candidates it may duplicate, found in SQL. */
  relatedContext(ticketId: string): Promise<RelatedContext>;
  proposeRelated(input: { ticketId: string; ticketNumber: number; messageId: string; suggestions: PlannedSuggestion[] }): Promise<{ actionIds: string[] }>;
  proposeSplits(input: { ticketId: string; messageId: string; issues: AcceptedIssue[] }): Promise<{ actionIds: string[] }>;
  /** An open merge suggestion at or above the threshold exists: don't auto-send. */
  hasStrongDuplicate(ticketId: string): Promise<boolean>;
}

export interface PipelineDeps {
  resolveModel(): Promise<{ provider: string; modelId: string; model: LanguageModel } | null>;
  claim(ticketId: string): Promise<
    | { outcome: "claimed"; ticket: { id: string; number: number; subject: string; requesterId: string; previousState?: AiStateValue } }
    | { outcome: "busy" | "missing" }
  >;
  setState(ticketId: string, state: "done" | "failed", meta?: Record<string, unknown>): Promise<void>;
  /** Ends a claim by restoring the earlier ai_state, with no event (single workflow steps). */
  release(ticketId: string, state: AiStateValue): Promise<void>;
  /** The database's clock (clock_timestamp()), the same clock ticket_events use. */
  databaseNow(): Promise<Date>;
  /** The ticket's current category and priority (a standalone draft step needs them). */
  currentTriage(ticketNumber: number): Promise<{ category: string | null; priority: string }>;
  markSkipped(ticketId: string): Promise<void>;
  findCompletedStep(ticketId: string, messageId: string, step: string): Promise<Record<string, unknown> | null>;
  recordRun(ticketId: string, messageId: string, run: StepRecord): Promise<void>;
  autoSendSettings(): Promise<{ autoSend: boolean; threshold: number }>;
  thread(ticketNumber: number): Promise<PipelineMessage[]>;
  previousSubjects(requesterId: string, ticketNumber: number): Promise<string[]>;
  /**
   * Active fields the AI may fill, plus the parents their dependent children
   * need (those with aiFillable false), so chains can be checked.
   */
  fillableFields(): Promise<(FieldDefForGuard & { description: string | null })[]>;
  /** The ticket's custom field values and department now (a workflow may already have set them). */
  ticketState(ticketNumber: number): Promise<{ custom: Record<string, unknown>; teamId: string | null }>;
  /** Whether an admin lets the AI route tickets, and the departments to pick from. */
  teamRouting(): Promise<{ enabled: boolean; teams: (TeamForGuard & { parentId: string | null })[]; defaultTeamId: string | null }>;
  agents(): Promise<{ id: string; name: string }[]>;
  searchKb(query: string): Promise<ArticleForPrompt[]>;
  publishedArticles(ids: string[]): Promise<ArticleForPrompt[]>;
  /** Applies the patch; returns the field keys that actually changed. */
  updateTicket(ticketNumber: number, patch: TicketPatch): Promise<string[]>;
  addDraft(ticketNumber: number, bodyMd: string): Promise<void>;
  reply(ticketNumber: number, bodyMd: string, citedArticleIds: string[], confidence: number): Promise<void>;
  /** A link customers can open for a published article, or null if none. */
  articleUrl(articleId: string): string | null;
  /** How the ticket came to exist (tickets.created_via). Left out: treated as an ordinary ticket. */
  ticketOrigin?(ticketId: string): Promise<string | null>;
  suggestions?: SuggestionDeps;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function runAiPipeline(input: PipelineInput): Promise<PipelineResult> {
  // Loaded lazily so unit tests of runAiPipelineWith never import the database.
  const { pipelineDeps } = await import("./pipeline-deps");
  return runAiPipelineWith(pipelineDeps(), input);
}

export async function runAiPipelineWith(deps: PipelineDeps, input: PipelineInput): Promise<PipelineResult> {
  const ai = await deps.resolveModel();
  if (!ai) {
    // No key: the app works as a plain helpdesk (prod Section 10).
    await deps.markSkipped(input.ticketId);
    return { status: "skipped", changedFields: [] };
  }

  const claim = await deps.claim(input.ticketId);
  if (claim.outcome !== "claimed") {
    // "busy": another copy is working this ticket; intake retries in a minute.
    return { status: claim.outcome === "busy" ? "busy" : "skipped", changedFields: [] };
  }

  const run = new PipelineRun(deps, ai, claim.ticket, input.messageId);
  try {
    if (input.trigger === "reply.received") {
      await run.summary();
    } else {
      await run.fullPipeline();
    }
    await deps.setState(input.ticketId, "done");
    return { status: "done", changedFields: [...new Set(run.changedFields)] };
  } catch (err) {
    await deps.setState(input.ticketId, "failed", { error: (err as Error).message?.slice(0, 300) }).catch(() => {});
    throw err;
  }
}

// ---------------------------------------------------------------------------
// One run of the pipeline for one ticket and one triggering message
// ---------------------------------------------------------------------------

type Ticket = { id: string; number: number; subject: string; requesterId: string };
export type ResolvedModel = { provider: string; modelId: string; model: LanguageModel };
type Model = ResolvedModel;

/** Exported for run-step.ts, which runs one step of it on its own. */
export class PipelineRun {
  changedFields: string[] = [];
  private threadCache: PipelineMessage[] | null = null;

  constructor(
    private deps: PipelineDeps,
    private ai: Model,
    private ticket: Ticket,
    /** The triggering message id, or any idempotency key (run-step.ts). */
    private messageId: string,
    /**
     * Standalone steps aren't tied to a message: duplicate-reply checks then
     * only look at what was written since this time (epoch ms).
     */
    private sinceMs?: number,
  ) {}

  async fullPipeline(): Promise<void> {
    const triage = await this.triage({ proposeSplits: true });
    await this.summary();
    // After the summary: candidates are found by the subject and summary.
    await this.related();
    const articles = await this.kbSearch(triage.searchQuery || this.ticket.subject);
    const answer = await this.answer(articles);

    const offered = articles.map((a) => a.id);
    const cited = answer.cited_article_ids.filter((id) => offered.includes(id));
    const published = (await this.deps.publishedArticles(cited)).map((a) => a.id);
    let decision = decideAutoSend({
      settings: await this.deps.autoSendSettings(),
      answer,
      offeredArticleIds: offered,
      publishedArticleIds: published,
    });
    // A split or cloned ticket: an agent is already on it (spec 6.2).
    const origin = decision.allowed ? await this.deps.ticketOrigin?.(this.ticket.id) : null;
    if (decision.allowed && origin && NO_AUTO_SEND_ORIGINS.includes(origin)) {
      decision = { allowed: false, reason: `No auto-send on a ${origin === "clone" ? "cloned" : "split"} ticket: drafted for an agent` };
    }
    // A likely duplicate of an open ticket: draft instead, so the same person
    // isn't answered twice about one issue before an agent decides (spec 8.1).
    if (decision.allowed && (await this.deps.suggestions?.hasStrongDuplicate(this.ticket.id))) {
      decision = { allowed: false, reason: "Likely duplicate of an open ticket: drafted for an agent to check" };
    }

    if (decision.allowed) {
      await this.sendReply(answer, decision.citedArticleIds, articles);
    } else if (answer.decision === "answer" && answer.answer_md) {
      // A good answer the admin hasn't allowed to auto-send becomes the draft.
      await this.saveDraft("draft", withSources(answer.answer_md, cited, articles, this.deps), {
        source: "answer",
        reason: decision.reason,
        citedArticleIds: cited,
      });
    } else {
      await this.handoffDraft(triage, articles);
    }
  }

  // Step 1 ------------------------------------------------------------------
  /** proposeSplits: only the full pipeline on a new ticket offers to split it. */
  async triage(options: { proposeSplits?: boolean } = {}): Promise<{ category: string | null; priority: string; searchQuery: string }> {
    const done = await this.deps.findCompletedStep(this.ticket.id, this.messageId, "triage");
    if (done) {
      this.changedFields.push(...((done.changedFields as string[]) ?? []));
      return {
        category: (done.category as string | null) ?? null,
        priority: (done.priority as string) ?? "normal",
        searchQuery: (done.searchQuery as string) ?? "",
      };
    }

    const thread = await this.thread();
    // The triggering message, or for a standalone step the latest one from the customer.
    const trigger = thread.find((m) => m.id === this.messageId) ?? thread.findLast((m) => m.direction === "in");
    const fields = (await this.deps.fillableFields()).filter((f) => !f.archived);
    const state = await this.deps.ticketState(this.ticket.number);
    const current = state.custom;
    // Departments are offered only when an admin allows AI routing and nobody
    // (a person or a ticket.created workflow) has moved the ticket off the
    // default department yet: people and rules win over the AI.
    const routing = await this.deps.teamRouting();
    const unrouted = state.teamId === null || state.teamId === routing.defaultTeamId;
    const prompt = triagePrompt({
      subject: this.ticket.subject,
      body: trigger?.bodyText ?? "",
      fields,
      current,
      previousSubjects: await this.deps.previousSubjects(this.ticket.requesterId, this.ticket.number),
      teams: routing.enabled && unrouted ? { tree: teamTree(routing.teams), currentTeamId: state.teamId } : null,
    });

    const result = await this.call("triage", TriageOutput, prompt, async (output) => {
      const custom = filterAiCustomValues(output.custom, fields, current);
      const team = filterAiTeam(output.department_id, { ...routing, currentTeamId: state.teamId });
      const patch: TicketPatch = { category: output.category, priority: output.priority };
      if (Object.keys(custom.accepted).length) patch.custom = custom.accepted;
      if (team.teamId) patch.teamId = team.teamId;
      const changed = await this.deps.updateTicket(this.ticket.number, patch);
      this.changedFields.push(...changed);
      const split = options.proposeSplits && trigger ? await this.proposeSplits(output.issues, trigger) : null;
      return {
        changedFields: changed,
        ...(split ? { splitSuggestions: split.suggested, issuesDropped: split.dropped } : {}),
        rejectedCustom: custom.rejected,
        ...(team.rejected ? { rejectedTeam: team.rejected } : {}),
        ...(routing.enabled && !unrouted ? { teamRouting: "Already routed" } : {}),
        category: output.category,
        priority: output.priority,
        urgencyReason: output.urgency_reason,
        language: output.language,
        searchQuery: output.search_query,
      };
    });
    return { category: result.category, priority: result.priority, searchQuery: result.search_query };
  }

  /**
   * Multi-issue emails (spec 8.2): with two or more requests whose excerpts
   * really are in the email, every request after the first becomes a split
   * suggestion. Returns null when the setting is off.
   */
  private async proposeSplits(issues: TriageOutput["issues"], trigger: PipelineMessage): Promise<{ suggested: number; dropped: number } | null> {
    const s = this.deps.suggestions;
    if (!s || !(await s.settings()).suggestSplits) return null;
    const { split, rejected } = issuesToSplit(issues, trigger.bodyText);
    if (split.length) await s.proposeSplits({ ticketId: this.ticket.id, messageId: trigger.id, issues: split });
    return { suggested: split.length, dropped: rejected };
  }

  // Step 2 ------------------------------------------------------------------
  async summary(): Promise<void> {
    if (await this.deps.findCompletedStep(this.ticket.id, this.messageId, "summary")) return;
    const prompt = summaryPrompt({ subject: this.ticket.subject, thread: await this.thread() });
    await this.call("summary", SummaryOutput, prompt, async (output) => {
      // The header summary isn't a workflow field, so it isn't reported as changed.
      await this.deps.updateTicket(this.ticket.number, { summary: output.summary });
      return { summary: output.summary };
    });
  }

  // Step 2b: likely duplicates (spec 8.1) --------------------------------------
  async related(): Promise<void> {
    const s = this.deps.suggestions;
    if (!s) return;
    if (await this.deps.findCompletedStep(this.ticket.id, this.messageId, "related")) return;
    const settings = await s.settings();
    if (!settings.suggestDuplicates) return;

    const started = Date.now();
    const context = await s.relatedContext(this.ticket.id);
    if ("skip" in context || context.candidates.length === 0) {
      // Nothing to compare: no model call, so no cost. Still on the timeline.
      const reason = "skip" in context ? context.skip : "No open tickets from this requester or organization match";
      await this.deps.recordRun(this.ticket.id, this.messageId, {
        step: "related",
        provider: "postgres",
        model: "full-text search",
        inputSummary: `Ticket #${this.ticket.number}: candidate search`,
        output: { candidates: [] },
        inputTokens: 0,
        outputTokens: 0,
        latencyMs: Date.now() - started,
        status: "ok",
        meta: { candidates: 0, modelCalled: false, reason },
      });
      return;
    }

    const candidateNumbers = context.candidates.map((c) => c.number);
    const prompt = relatedPrompt({ ticket: context.ticket, candidates: context.candidates });
    await this.call("related", RelatedOutput, prompt, async (output) => {
      const planned = planSuggestions({ ticketNumber: this.ticket.number, matches: output.matches, candidateNumbers, threshold: settings.mergeThreshold });
      const { actionIds } = planned.length
        ? await s.proposeRelated({ ticketId: this.ticket.id, ticketNumber: this.ticket.number, messageId: this.messageId, suggestions: planned })
        : { actionIds: [] };
      return {
        candidates: candidateNumbers.length,
        candidateNumbers,
        modelCalled: true,
        suggestions: planned.map((p) => ({ type: p.type, otherNumber: p.otherNumber, confidence: p.confidence })),
        // Matches naming a ticket that wasn't a candidate are dropped (Rule 8).
        dropped: output.matches.length - planned.length,
        actionIds,
      };
    });
  }

  // Step 3 (Postgres full-text search, no model call) ------------------------
  async kbSearch(query: string): Promise<ArticleForPrompt[]> {
    const done = await this.deps.findCompletedStep(this.ticket.id, this.messageId, "kb_search");
    if (done) {
      // Re-read the same articles; any that were unpublished since drop out.
      return this.deps.publishedArticles((done.articleIds as string[]) ?? []);
    }
    const started = Date.now();
    const articles = (await this.deps.searchKb(query)).slice(0, 3);
    await this.deps.recordRun(this.ticket.id, this.messageId, {
      step: "kb_search",
      provider: "postgres",
      model: "full-text search",
      inputSummary: `Query: ${query}`,
      output: { articleIds: articles.map((a) => a.id) },
      inputTokens: 0,
      outputTokens: 0,
      latencyMs: Date.now() - started,
      status: "ok",
      meta: { query, articleIds: articles.map((a) => a.id), articleTitles: articles.map((a) => a.title) },
    });
    return articles;
  }

  // Step 4 ------------------------------------------------------------------
  private async answer(articles: ArticleForPrompt[]): Promise<AnswerOutput> {
    const done = await this.deps.findCompletedStep(this.ticket.id, this.messageId, "answer");
    if (done?.answer) return AnswerOutput.parse(done.answer);
    const prompt = answerPrompt({ subject: this.ticket.subject, thread: await this.thread(), articles });
    const output = await this.call("answer", AnswerOutput, prompt, async (o) => ({
      decision: o.decision,
      confidence: o.confidence,
      citedArticleIds: o.cited_article_ids,
      reason: o.reason,
      answer: o,
    }));
    return output;
  }

  private async sendReply(answer: AnswerOutput, cited: string[], articles: ArticleForPrompt[]): Promise<void> {
    const done = await this.deps.findCompletedStep(this.ticket.id, this.messageId, "reply");
    if (done) {
      this.changedFields.push(...((done.changedFields as string[]) ?? []));
      return;
    }
    // Crash safety: if a reply already went out for this message, don't send twice.
    if (!(await this.aiAlreadyWrote("public"))) {
      const body = withSources(answer.answer_md ?? "", cited, articles, this.deps);
      await this.deps.reply(this.ticket.number, body, cited, answer.confidence);
    }
    // Resolving can be refused, e.g. a field marked "required to resolve" is
    // empty. The reply already went out, so leave the ticket open for an
    // agent instead of failing (a retry would hit the same rule forever).
    let changed: string[] = [];
    let resolveSkipped: string | null = null;
    try {
      changed = await this.deps.updateTicket(this.ticket.number, { status: "resolved" });
    } catch (err) {
      if (!(err instanceof ValidationFailed)) throw err;
      resolveSkipped = err.issues.status ?? err.message;
    }
    this.changedFields.push(...changed);
    await this.deps.recordRun(this.ticket.id, this.messageId, {
      step: "reply",
      provider: this.ai.provider,
      model: this.ai.modelId,
      inputSummary: "Auto-send: grounded answer above the confidence threshold",
      output: { citedArticleIds: cited },
      inputTokens: 0,
      outputTokens: 0,
      latencyMs: 0,
      status: "ok",
      meta: { citedArticleIds: cited, confidence: answer.confidence, changedFields: changed, ...(resolveSkipped ? { resolveSkipped } : {}) },
    });
  }

  // Step 5 ------------------------------------------------------------------
  async handoffDraft(triage: { category: string | null; priority: string }, articles: ArticleForPrompt[]): Promise<void> {
    if (await this.deps.findCompletedStep(this.ticket.id, this.messageId, "draft")) return;
    const agents = await this.deps.agents();
    const prompt = draftPrompt({ subject: this.ticket.subject, thread: await this.thread(), triage, articles, agents });
    await this.call("draft", DraftOutput, prompt, async (output) => {
      // Only an id from the list we gave counts; anything else is ignored.
      const suggested = agents.find((a) => a.id === output.suggested_assignee_id) ?? null;
      if (!(await this.aiAlreadyWrote("internal"))) await this.deps.addDraft(this.ticket.number, toEmailText(output.draft_md));
      return { source: "handoff", suggestedAssignee: suggested, reason: output.reason };
    });
  }

  private async saveDraft(step: AiRunStep, bodyMd: string, meta: Record<string, unknown>): Promise<void> {
    if (await this.deps.findCompletedStep(this.ticket.id, this.messageId, step)) return;
    if (!(await this.aiAlreadyWrote("internal"))) await this.deps.addDraft(this.ticket.number, bodyMd);
    await this.deps.recordRun(this.ticket.id, this.messageId, {
      step,
      provider: this.ai.provider,
      model: this.ai.modelId,
      inputSummary: "Draft from the answer step",
      output: { draftMd: bodyMd },
      inputTokens: 0,
      outputTokens: 0,
      latencyMs: 0,
      status: "ok",
      meta,
    });
  }

  // Helpers -----------------------------------------------------------------

  private async thread(): Promise<PipelineMessage[]> {
    // Only public messages: internal notes and old drafts aren't part of the
    // conversation with the customer.
    this.threadCache ??= (await this.deps.thread(this.ticket.number)).filter((m) => m.visibility === "public");
    return this.threadCache;
  }

  /** Did the AI already write a message of this kind after the triggering message? */
  private async aiAlreadyWrote(visibility: "public" | "internal"): Promise<boolean> {
    const all = await this.deps.thread(this.ticket.number);
    const trigger = all.find((m) => m.id === this.messageId);
    const since = this.sinceMs ?? (trigger ? Date.parse(trigger.createdAt) : 0);
    return all.some((m) => m.authorType === "ai" && m.visibility === visibility && Date.parse(m.createdAt) >= since);
  }

  /**
   * Calls the model for one step, validates the output against the step's
   * schema, applies it, and records ai_runs + an ai_step event. A provider or
   * validation error is recorded and rethrown, so the job retries.
   */
  private async call<S extends z.ZodType, M extends Record<string, unknown>>(
    step: AiRunStep,
    schema: S,
    prompt: PromptMessage,
    apply: (output: z.infer<S>) => Promise<M>,
  ): Promise<z.infer<S>> {
    const started = Date.now();
    const base = {
      step,
      provider: this.ai.provider,
      model: this.ai.modelId,
      inputSummary: `Ticket #${this.ticket.number}: ${this.ticket.subject}`.slice(0, 200),
    };
    let output: z.infer<S>;
    let usage = { inputTokens: 0, outputTokens: 0 };
    try {
      const result = await generateText({
        model: this.ai.model,
        system: prompt.system,
        prompt: prompt.prompt,
        output: Output.object({ schema }),
        maxRetries: 2,
        abortSignal: AbortSignal.timeout(60_000),
      });
      output = result.output as z.infer<S>;
      usage = { inputTokens: result.usage.inputTokens ?? 0, outputTokens: result.usage.outputTokens ?? 0 };
    } catch (err) {
      await this.deps.recordRun(this.ticket.id, this.messageId, {
        ...base,
        output: null,
        ...usage,
        latencyMs: Date.now() - started,
        status: "error",
        error: (err as Error).message ?? "AI call failed",
      });
      throw err;
    }
    const meta = await apply(output);
    await this.deps.recordRun(this.ticket.id, this.messageId, {
      ...base,
      output,
      ...usage,
      latencyMs: Date.now() - started,
      status: "ok",
      meta,
    });
    return output;
  }
}

/** Adds "Sources" links under an answer so every claim points to an article. */
export function withSources(
  answerMd: string,
  citedIds: string[],
  articles: ArticleForPrompt[],
  deps: Pick<PipelineDeps, "articleUrl">,
): string {
  // Replies are plain-text email (see plain-text.ts).
  const answer = toEmailText(answerMd);
  const cited = articles.filter((a) => citedIds.includes(a.id));
  if (!cited.length) return answer;
  const lines = cited.map((a) => {
    const url = deps.articleUrl(a.id);
    return url ? `- ${a.title}: ${url}` : `- ${a.title}`;
  });
  return `${answer}\n\nSources:\n${lines.join("\n")}`;
}
