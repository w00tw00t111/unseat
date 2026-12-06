// AI service: AI settings, the connection test, and the bookkeeping the
// pipeline needs (claiming a ticket, recording each step for the glass box).
//
// The pipeline itself lives in lib/ai/pipeline.ts and calls this service and
// the ticket, field and KB services. It never touches the database directly.

import { generateText, Output } from "ai";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { aiActor, type Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { decryptSecret, encryptSecret, lastFour } from "@/lib/crypto";
import { getDb } from "@/lib/db/client";
import { aiRuns, ticketEvents, tickets } from "@/lib/db/schema";
import { AI_STATES } from "@/lib/db/schema/enums";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { getSetting, setSetting, writeAdminEvent } from "@/lib/settings";
import type { AIProviderId } from "@/lib/ai/provider";
import { improveReplyPrompt, summaryPrompt, type PromptMessage } from "@/lib/ai/prompts";
import { ImproveReplyOutput, SummaryOutput, type AiRunStep } from "@/lib/ai/schemas";
import { Conflict, Forbidden } from "@/lib/errors";
import * as ticketsService from "./tickets";
import { createProvider, DEFAULT_PRICES, mockRequested, PROVIDER_INFO, SELECTABLE_PROVIDERS } from "@/lib/ai/registry";
import { syncModelPrices } from "./ai-prices";
import { parseInput } from "./shared";

// ---------------------------------------------------------------------------
// Settings (Settings > AI and the setup wizard's AI step)
// ---------------------------------------------------------------------------

export type ModelPrice = { input: number; output: number };

/** What the settings screen may see. Never the key itself (Rule 10). */
export type AiSettingsView = {
  provider: (typeof SELECTABLE_PROVIDERS)[number] | null;
  model: string | null;
  autoSend: boolean;
  autoSendThreshold: number;
  /** The AI may move a new ticket to one of the active teams. */
  routeToTeam: boolean;
  /** Last 4 characters of the stored key, or null when no key is saved. */
  keyLast4: string | null;
  /** Stored prices merged over the defaults, USD per million tokens. */
  prices: Record<string, ModelPrice>;
  /** True when AI_PROVIDER=mock replaces the real provider (tests, demos). */
  mockActive: boolean;
};

const Price = z.object({ input: z.number().min(0).max(1000), output: z.number().min(0).max(1000) });

export const SaveAiSettingsInput = z.object({
  provider: z.enum(SELECTABLE_PROVIDERS).nullable(),
  model: z.string().trim().max(100).nullable(),
  autoSend: z.boolean(),
  autoSendThreshold: z.number().min(0).max(1),
  /** Left out (an older form): keep what's saved. */
  routeToTeam: z.boolean().optional(),
  /** A new key to store. Leave empty to keep the saved key. */
  apiKey: z.string().trim().max(500).optional(),
  removeKey: z.boolean().default(false),
  prices: z.record(z.string().min(1).max(100), Price).default({}),
});

export const TestConnectionInput = z.object({
  provider: z.enum(SELECTABLE_PROVIDERS),
  model: z.string().trim().max(100).nullable(),
  /** A key typed into the form but not saved yet. Falls back to the saved key. */
  apiKey: z.string().trim().max(500).optional(),
});

type StoredAi = Awaited<ReturnType<typeof getSetting<"ai">>>;

/** The stored `prices` (added to the settings registry by Platform) if present. */
function storedPrices(value: StoredAi): Record<string, ModelPrice> {
  const prices = (value as { prices?: unknown }).prices;
  const parsed = z.record(z.string(), Price).safeParse(prices ?? {});
  return parsed.success ? parsed.data : {};
}

function toView(value: StoredAi): AiSettingsView {
  return {
    provider: value.provider,
    model: value.model,
    autoSend: value.autoSend,
    autoSendThreshold: value.autoSendThreshold,
    routeToTeam: value.routeToTeam ?? false,
    keyLast4: value.apiKey?.last4 ?? null,
    prices: { ...DEFAULT_PRICES, ...storedPrices(value) },
    mockActive: mockRequested(),
  };
}

export async function getAiSettings(actor: Actor): Promise<AiSettingsView> {
  assertCan(actor, "settings.manage");
  return toView(await getSetting("ai"));
}

export async function saveAiSettings(actor: Actor, input: z.input<typeof SaveAiSettingsInput>): Promise<AiSettingsView> {
  assertCan(actor, "settings.manage");
  const data = parseInput(SaveAiSettingsInput, input);
  const before = await getSetting("ai");

  let apiKey = before.apiKey;
  if (data.removeKey) apiKey = null;
  if (data.apiKey) apiKey = { ciphertext: await encryptSecret(data.apiKey), last4: lastFour(data.apiKey) };
  // A key belongs to one provider. Switching providers without a new key drops it.
  if (!data.apiKey && data.provider !== before.provider) apiKey = null;

  const provider = data.provider;
  const after = {
    provider,
    model: provider ? data.model || PROVIDER_INFO[provider].defaultModel : null,
    autoSend: data.autoSend,
    autoSendThreshold: data.autoSendThreshold,
    routeToTeam: data.routeToTeam ?? before.routeToTeam ?? false,
    apiKey,
    // Only prices that differ from the defaults are stored.
    prices: Object.fromEntries(
      Object.entries(data.prices).filter(([model, p]) => {
        const d = DEFAULT_PRICES[model];
        return !d || d.input !== p.input || d.output !== p.output;
      }),
    ),
  };

  // Audit without secrets: the key only shows as "changed".
  const safe = (v: typeof after | StoredAi) => ({
    provider: v.provider,
    model: v.model,
    autoSend: v.autoSend,
    autoSendThreshold: v.autoSendThreshold,
    routeToTeam: v.routeToTeam ?? false,
  });
  await getDb().transaction(async (tx) => {
    await setSetting("ai", after as StoredAi, tx);
    await writeAdminEvent(tx, actor, {
      type: "ai_settings_updated",
      entity: "settings",
      entityId: "ai",
      oldValue: safe(before),
      newValue: safe(after),
      meta: { keyChanged: before.apiKey?.ciphertext !== apiKey?.ciphertext },
    });
    // The price table behind reporting.ai_runs.cost_usd follows the saved prices.
    await syncModelPrices(tx, after.prices);
  });
  return toView(after as StoredAi);
}

/** Removes anything that looks like an API key from a provider's error message. */
export function redactSecrets(message: string, key?: string): string {
  let out = message;
  if (key) out = out.split(key).join("[key]");
  return out.replace(/\b(sk|sk-ant|sk-proj)-[A-Za-z0-9_-]{6,}/g, "[key]").slice(0, 300);
}

/** Sends a tiny request to check the provider, model and key work together. */
export async function testConnection(
  actor: Actor,
  input: z.input<typeof TestConnectionInput>,
): Promise<{ ok: boolean; message: string; latencyMs: number }> {
  assertCan(actor, "settings.manage");
  const data = parseInput(TestConnectionInput, input);
  const stored = await getSetting("ai");

  let key = data.apiKey;
  if (!key && stored.apiKey && stored.provider === data.provider) {
    try {
      key = await decryptSecret(stored.apiKey.ciphertext);
    } catch (err) {
      return { ok: false, message: (err as Error).message, latencyMs: 0 };
    }
  }
  if (!key) return { ok: false, message: "Enter an API key first.", latencyMs: 0 };

  const modelId = data.model || PROVIDER_INFO[data.provider].defaultModel;
  const started = Date.now();
  try {
    await generateText({
      model: createProvider(data.provider, key).model(modelId),
      prompt: "Reply with the single word OK.",
      maxOutputTokens: 16,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(20_000),
    });
    return { ok: true, message: `Connected to ${PROVIDER_INFO[data.provider].label} (${modelId}).`, latencyMs: Date.now() - started };
  } catch (err) {
    return { ok: false, message: redactSecrets((err as Error).message ?? "Connection failed", key), latencyMs: Date.now() - started };
  }
}

// ---------------------------------------------------------------------------
// Model resolution and status
// ---------------------------------------------------------------------------

export type ResolvedModel = {
  provider: AIProviderId;
  modelId: string;
  model: ReturnType<ReturnType<typeof createProvider>["model"]>;
};

let warnedMockInProduction = false;

/**
 * The model the pipeline should use, or null when AI isn't connected (the app
 * then works as a plain helpdesk). Server-only: the decrypted key never
 * leaves this function.
 */
export async function resolveAiModel(): Promise<ResolvedModel | null> {
  if (mockRequested()) {
    if (process.env.VERCEL_ENV === "production" && !warnedMockInProduction) {
      warnedMockInProduction = true;
      console.warn("WARNING: AI_PROVIDER=mock is set in production. The AI returns canned demo answers. Remove it to use your real provider.");
    }
    const provider = createProvider("mock", "");
    return { provider: "mock", modelId: "mock-model", model: provider.model("mock-model") };
  }
  const stored = await getSetting("ai");
  if (!stored.provider || !stored.apiKey) return null;
  let key: string;
  try {
    key = await decryptSecret(stored.apiKey.ciphertext);
  } catch {
    console.warn("ai: the stored API key can't be decrypted (APP_SECRET changed?). AI is off until it's entered again.");
    return null;
  }
  const modelId = stored.model || PROVIDER_INFO[stored.provider].defaultModel;
  return { provider: stored.provider, modelId, model: createProvider(stored.provider, key).model(modelId) };
}

/** For the status panel: booleans and names only. */
export async function getAiStatus(): Promise<{ connected: boolean; provider: string | null; model: string | null; mock: boolean }> {
  if (mockRequested()) return { connected: true, provider: "mock", model: "mock-model", mock: true };
  try {
    const stored = await getSetting("ai");
    return { connected: Boolean(stored.provider && stored.apiKey), provider: stored.provider, model: stored.model, mock: false };
  } catch {
    return { connected: false, provider: null, model: null, mock: false };
  }
}

/** Whether an admin lets the AI move tickets to a team (off by default). */
export async function getTeamRoutingSetting(): Promise<boolean> {
  return (await getSetting("ai")).routeToTeam ?? false;
}

export async function getAutoSendSettings(): Promise<{ autoSend: boolean; threshold: number }> {
  const stored = await getSetting("ai");
  return { autoSend: stored.autoSend, threshold: stored.autoSendThreshold };
}

// ---------------------------------------------------------------------------
// Pipeline bookkeeping (called by lib/ai/pipeline.ts only)
// ---------------------------------------------------------------------------

export type AiState = (typeof AI_STATES)[number];

export type ClaimedTicket = {
  id: string;
  number: number;
  subject: string;
  requesterId: string;
  /** ai_state before the claim, so a single workflow step can put it back. */
  previousState: AiState;
};

/** A run left "running" longer than this is assumed crashed and may be taken over. */
const STALE_RUN_MINUTES = 10;

/**
 * Marks the ticket as "AI running" so two copies of the pipeline (a retry
 * racing the first attempt) never work the same ticket at once. The row is
 * locked and updated in one statement, so only one caller wins.
 */
export async function claimTicketForAi(
  ticketId: string,
): Promise<{ outcome: "claimed"; ticket: ClaimedTicket } | { outcome: "busy" | "missing" }> {
  const db = getDb();
  const rows = (await db.execute(sql`
    with prev as (select id, ai_state from tickets where id = ${ticketId} for no key update)
    update tickets t set ai_state = 'running', updated_at = now()
    from prev
    where t.id = prev.id
      and (prev.ai_state <> 'running' or t.updated_at < now() - make_interval(mins => ${STALE_RUN_MINUTES}))
    returning t.id, t.number, t.subject, t.requester_id, prev.ai_state as previous_state`)) as unknown as {
    id: string;
    number: number;
    subject: string;
    requester_id: string;
    previous_state: AiState;
  }[];
  const row = rows[0];
  if (row) {
    return {
      outcome: "claimed",
      ticket: { id: row.id, number: row.number, subject: row.subject, requesterId: row.requester_id, previousState: row.previous_state },
    };
  }
  const exists = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.id, ticketId)).limit(1);
  return { outcome: exists[0] ? "busy" : "missing" };
}

/**
 * The database's clock. ticket_events use clock_timestamp(), so a "since"
 * taken from here can never miss events because the app's clock drifts.
 */
export async function databaseNow(): Promise<Date> {
  const rows = (await getDb().execute(sql`select clock_timestamp() as now`)) as unknown as { now: Date | string }[];
  return new Date(rows[0].now);
}

/**
 * Ends a claim without recording a change: puts ai_state back to what it was
 * before claimTicketForAi. Used by single workflow steps (lib/ai/run-step.ts),
 * which shouldn't mark the whole pipeline "done". The claim wrote no event,
 * so the release writes none either; each step has its own ai_step event.
 */
export async function releaseTicketForAi(ticketId: string, state: AiState): Promise<void> {
  // A stale "running" left by a crash isn't worth restoring.
  const next = state === "running" ? "none" : state;
  await getDb()
    .update(tickets)
    .set({ aiState: next })
    .where(and(eq(tickets.id, ticketId), eq(tickets.aiState, "running")));
}

/** Sets ai_state (done, failed, skipped) and records it on the timeline (Rule 6). */
export async function setAiState(ticketId: string, state: AiState, meta: Record<string, unknown> = {}): Promise<void> {
  await getDb().transaction(async (tx) => {
    const before = await tx.select({ aiState: tickets.aiState }).from(tickets).where(eq(tickets.id, ticketId)).limit(1);
    if (!before[0] || before[0].aiState === state) return;
    await tx.update(tickets).set({ aiState: state }).where(eq(tickets.id, ticketId));
    await writeTicketEvent(tx, aiActor(), {
      ticketId,
      type: "ai_step",
      field: "ai_state",
      oldValue: before[0].aiState,
      newValue: state,
      meta: { step: "pipeline", ...meta },
    });
  });
}

/** Sets ai_state to "skipped" only if the AI never ran on this ticket. */
export async function markAiSkippedIfUntouched(ticketId: string): Promise<void> {
  const rows = await getDb().select({ aiState: tickets.aiState }).from(tickets).where(eq(tickets.id, ticketId)).limit(1);
  if (rows[0] && (rows[0].aiState === "none" || rows[0].aiState === "pending")) {
    await setAiState(ticketId, "skipped", { reason: "AI not connected" });
  }
}

export type AiRunRecord = {
  ticketId: string;
  /** The message that triggered this run: makes each step idempotent per message. */
  messageId: string;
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
  /** Shown on the timeline: articles used, fields changed, decision, etc. */
  meta?: Record<string, unknown>;
};

/** Writes the ai_runs row and its ai_step timeline event together (glass box). */
export async function recordAiRun(run: AiRunRecord): Promise<void> {
  await getDb().transaction(async (tx) => {
    const inserted = await tx
      .insert(aiRuns)
      .values({
        ticketId: run.ticketId,
        step: run.step,
        provider: run.provider,
        model: run.model,
        inputSummary: run.inputSummary.slice(0, 500),
        output: run.output ?? null,
        inputTokens: run.inputTokens,
        outputTokens: run.outputTokens,
        latencyMs: run.latencyMs,
        status: run.status,
        error: run.error ? run.error.slice(0, 1000) : null,
      })
      .returning({ id: aiRuns.id });
    await writeTicketEvent(tx, aiActor(), {
      ticketId: run.ticketId,
      type: "ai_step",
      meta: {
        step: run.step,
        status: run.status,
        runId: inserted[0].id,
        messageId: run.messageId,
        provider: run.provider,
        model: run.model,
        inputTokens: run.inputTokens,
        outputTokens: run.outputTokens,
        latencyMs: run.latencyMs,
        ...(run.error ? { error: run.error.slice(0, 300) } : {}),
        ...run.meta,
      },
    });
  });
}

/**
 * If this step already finished OK for this message, returns what it
 * recorded (so a retry skips it and can still report the fields it changed).
 */
export async function findCompletedStep(
  ticketId: string,
  messageId: string,
  step: string,
): Promise<Record<string, unknown> | null> {
  const rows = await getDb()
    .select({ meta: ticketEvents.meta })
    .from(ticketEvents)
    .where(
      and(
        eq(ticketEvents.ticketId, ticketId),
        eq(ticketEvents.type, "ai_step"),
        sql`${ticketEvents.meta}->>'messageId' = ${messageId}`,
        sql`${ticketEvents.meta}->>'step' = ${step}`,
        sql`${ticketEvents.meta}->>'status' = 'ok'`,
      ),
    )
    .limit(1);
  return rows[0]?.meta ?? null;
}

// ---------------------------------------------------------------------------
// On-demand helpers for agents: "Summarize" and "Improve reply"
//
// They return text only. Nothing is stored on the ticket or sent, so no
// ticket_events row is written (Rule 6 covers changes). Each call leaves one
// ai_runs row for cost tracking, with counts only: never the customer's or
// the agent's text.
// ---------------------------------------------------------------------------

export const SummarizeThreadInput = z.object({ number: z.number().int().positive() });

export const ImproveReplyInput = z.object({
  number: z.number().int().positive(),
  draft: z.string().trim().min(1).max(20_000),
});

/** Two short lines about the ticket, for an agent catching up. */
export async function summarizeThread(
  actor: Actor,
  input: z.input<typeof SummarizeThreadInput>,
): Promise<{ summary: string }> {
  const { number } = parseInput(SummarizeThreadInput, input);
  const context = await helperContext(actor, number);
  const output = await runHelper(actor, context, {
    step: "summary_on_demand",
    prompt: summaryPrompt({ subject: context.subject, thread: context.thread }),
    schema: SummaryOutput,
    inputSummary: `thread: ${context.thread.length} messages`,
    text: (o) => o.summary,
  });
  return { summary: output };
}

/** The agent's draft, rewritten clearer and friendlier. The agent decides whether to use it. */
export async function improveReply(
  actor: Actor,
  input: z.input<typeof ImproveReplyInput>,
): Promise<{ reply: string }> {
  const { number, draft } = parseInput(ImproveReplyInput, input);
  const context = await helperContext(actor, number);
  const output = await runHelper(actor, context, {
    step: "improve_reply",
    prompt: improveReplyPrompt({ subject: context.subject, thread: context.thread, reply: draft }),
    schema: ImproveReplyOutput,
    inputSummary: `thread: ${context.thread.length} messages, draft: ${draft.length} chars`,
    text: (o) => o.reply_md,
  });
  return { reply: output };
}

type HelperContext = {
  ticketId: string;
  subject: string;
  thread: { direction: "in" | "out"; authorType: string; bodyText: string; createdAt: string }[];
  ai: NonNullable<Awaited<ReturnType<typeof resolveAiModel>>>;
};

/** Permission checks, the model, and the ticket as the AI is allowed to see it. */
async function helperContext(actor: Actor, number: number): Promise<HelperContext> {
  // Agent-facing helpers: the AI or a workflow calling them makes no sense.
  if (actor.type === "ai" || actor.type === "workflow") {
    throw new Forbidden("These AI helpers are for agents only");
  }
  assertCan(actor, "ticket.reply");
  // The caller must be able to see the ticket (throws NotFound/Forbidden otherwise).
  await ticketsService.get(actor, { number });

  const ai = await resolveAiModel();
  if (!ai) throw new Conflict("AI isn't connected. An admin can add a key in Settings > AI.");

  // Reads for the prompt go through the ticket service as the AI (Rule 8).
  const reader = aiActor();
  const ticket = await ticketsService.get(reader, { number });
  const messages = await ticketsService.listMessages(reader, { number });
  const [row] = await getDb().select({ id: tickets.id }).from(tickets).where(eq(tickets.number, number));
  return {
    ticketId: row.id,
    subject: ticket.subject,
    // Internal notes and drafts never reach the model, same as the pipeline.
    thread: messages.filter((m) => m.visibility === "public"),
    ai,
  };
}

async function runHelper<T>(
  actor: Actor,
  context: HelperContext,
  job: { step: AiRunStep; prompt: PromptMessage; schema: z.ZodType<T>; inputSummary: string; text: (output: T) => string },
): Promise<string> {
  const started = Date.now();
  const base = {
    ticketId: context.ticketId,
    step: job.step,
    provider: context.ai.provider,
    model: context.ai.modelId,
    inputSummary: job.inputSummary,
  };
  try {
    const result = await generateText({
      model: context.ai.model,
      system: job.prompt.system,
      prompt: job.prompt.prompt,
      output: Output.object({ schema: job.schema }),
      maxRetries: 1,
      abortSignal: AbortSignal.timeout(30_000),
    });
    const text = job.text(result.output).trim();
    await getDb()
      .insert(aiRuns)
      .values({
        ...base,
        output: { chars: text.length, requestedBy: actor.id },
        inputTokens: result.usage.inputTokens ?? 0,
        outputTokens: result.usage.outputTokens ?? 0,
        latencyMs: Date.now() - started,
        status: "ok",
      });
    return text;
  } catch (err) {
    const message = redactSecrets((err as Error).message ?? "AI request failed");
    await getDb()
      .insert(aiRuns)
      .values({
        ...base,
        output: { requestedBy: actor.id },
        inputTokens: 0,
        outputTokens: 0,
        latencyMs: Date.now() - started,
        status: "error",
        error: message,
      });
    throw new Error(`The AI request failed: ${message}`);
  }
}
