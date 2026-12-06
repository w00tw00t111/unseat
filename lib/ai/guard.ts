// Rule 8 guards: the checks that stand between a model's output and any change.
//
// The model only returns structured data. These pure functions decide what of
// it may be applied. They are deliberately strict and easy to unit test:
// when in doubt, the answer is "no", and a human gets a draft instead.

import { aiActor } from "@/lib/auth/actor";
import { Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { getSetting } from "@/lib/settings";
import { chainDepth, optionsFor, validateChain, type ChainOption } from "@/lib/fields/chain";
import * as kb from "@/lib/services/kb";
import type { AnswerOutput } from "./schemas";

// ---------------------------------------------------------------------------
// Auto-send: may the AI reply to the customer on its own?
// ---------------------------------------------------------------------------

export type AutoSendSettings = { autoSend: boolean; threshold: number };

export type AutoSendDecision = { allowed: true; citedArticleIds: string[] } | { allowed: false; reason: string };

/**
 * An answer is sent only when ALL of these hold:
 * - the admin turned auto-send on,
 * - the model chose "answer" with a non-empty reply,
 * - its confidence reaches the admin's threshold,
 * - it cites at least one article, and every cited article is one we showed
 *   it (from KB search) AND is published right now.
 */
export function decideAutoSend(input: {
  settings: AutoSendSettings;
  answer: AnswerOutput;
  /** Article ids the KB search step gave to the model. */
  offeredArticleIds: string[];
  /** Ids among the cited ones that are currently published. */
  publishedArticleIds: string[];
}): AutoSendDecision {
  const { settings, answer } = input;
  if (!settings.autoSend) return { allowed: false, reason: "Auto-send is off" };
  if (answer.decision !== "answer") return { allowed: false, reason: "Model handed off" };
  if (!answer.answer_md || !answer.answer_md.trim()) return { allowed: false, reason: "Empty answer" };
  if (!(answer.confidence >= settings.threshold)) {
    return { allowed: false, reason: `Confidence ${answer.confidence} is below ${settings.threshold}` };
  }
  const cited = [...new Set(answer.cited_article_ids)];
  if (cited.length === 0) return { allowed: false, reason: "No cited article" };
  const offered = new Set(input.offeredArticleIds);
  const published = new Set(input.publishedArticleIds);
  for (const id of cited) {
    if (!offered.has(id)) return { allowed: false, reason: "Cited an article that wasn't provided" };
    if (!published.has(id)) return { allowed: false, reason: "Cited an unpublished article" };
  }
  return { allowed: true, citedArticleIds: cited };
}

/**
 * The ticket service calls this before saving a public reply from the AI
 * actor (the "service additionally checks" note in can.ts). It re-reads the
 * admin's settings and the articles from the database, so even a bug in the
 * pipeline can't send an ungrounded reply. Throws Forbidden when not allowed.
 */
export async function assertAiReplyAllowed(input: { citedArticleIds?: string[]; confidence?: number }): Promise<void> {
  const settings = await getSetting("ai");
  if (!settings.autoSend) throw new Forbidden("AI replies need auto-send turned on by an admin");
  const confidence = input.confidence ?? 0;
  if (!(confidence >= settings.autoSendThreshold)) {
    throw new Forbidden(`AI confidence ${confidence} is below the auto-send threshold`);
  }
  const cited = [...new Set(input.citedArticleIds ?? [])];
  if (cited.length === 0) throw new Forbidden("AI replies must cite a published article");
  for (const id of cited) {
    try {
      // As the AI actor, kb.get only returns published articles.
      const article = await kb.get(aiActor(), { id });
      if (!article.published) throw new Forbidden("AI reply cites an unpublished article");
    } catch (err) {
      if (err instanceof NotFound || err instanceof ValidationFailed) throw new Forbidden("AI reply cites a missing or unpublished article");
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// Custom fields: which AI-proposed values may be written?
// ---------------------------------------------------------------------------

export type FieldDefForGuard = {
  key: string;
  label: string;
  type: string;
  /** Dependent dropdowns: the parent field's key (Make for Model). */
  dependsOn?: string | null;
  /** On a child field, `parent` is the parent option's value. */
  options: ChainOption[];
  aiFillable: boolean;
  archived: boolean;
};

export type CustomFilterResult = {
  accepted: Record<string, unknown>;
  rejected: { key: string; reason: string }[];
};

const MAX_TEXT = 500;

/**
 * Converts one string from the model into a typed value, or null if invalid.
 * `preferred` are the options to try first: for a child field, the ones under
 * the parent's value, so a label used under several parents ("Blue" for two
 * Models) picks the right one.
 */
function coerce(def: FieldDefForGuard, raw: string, preferred: ChainOption[] = []): unknown | null {
  const value = raw.trim();
  if (!value) return null;
  const sameAs = (v: string) => (a: string) => a.toLowerCase() === v.toLowerCase();
  const matchOption = (v: string) => {
    const is = sameAs(v);
    return (
      preferred.find((o) => is(o.value) || is(o.label))?.value ??
      def.options.find((o) => is(o.value))?.value ??
      def.options.find((o) => is(o.label))?.value ??
      null
    );
  };

  switch (def.type) {
    case "text":
    case "paragraph":
      return value.slice(0, MAX_TEXT);
    case "number": {
      const n = Number(value);
      return Number.isInteger(n) ? n : null;
    }
    case "decimal": {
      const n = Number(value);
      return Number.isFinite(n) ? n : null;
    }
    case "checkbox":
      if (/^(true|yes)$/i.test(value)) return true;
      if (/^(false|no)$/i.test(value)) return false;
      return null;
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) ? value : null;
    case "url":
      return /^https?:\/\/\S+$/i.test(value) ? value : null;
    case "dropdown":
      return matchOption(value);
    case "multiselect": {
      const picked = value.split(",").map((v) => matchOption(v.trim()));
      return picked.length && picked.every((v) => v !== null) ? [...new Set(picked)] : null;
    }
    default:
      // "agent" (a user reference) and any future type: the AI may not set it.
      return null;
  }
}

/**
 * Keeps only values for active fields an admin marked "AI may fill", converted
 * to the field's type. Everything else is rejected with a reason (shown in the
 * glass-box timeline). The ticket service validates again before saving.
 *
 * Dependent dropdowns (Make → Model → Color) are checked from the top down
 * against `current`, the ticket's values now: a partial chain (a Make alone)
 * is fine, and a child that doesn't sit under its parent's value is dropped
 * with a reason, together with anything below it. `defs` must include the
 * parents of fillable children even when those parents aren't fillable.
 */
export function filterAiCustomValues(
  values: { key: string; value: string }[],
  defs: FieldDefForGuard[],
  current: Record<string, unknown> = {},
): CustomFilterResult {
  const byKey = new Map(defs.map((d) => [d.key, d]));
  // Parents before children, whatever order the model used (otherwise its order).
  const ordered = [...values].sort((a, b) => chainDepth(defs, a.key) - chainDepth(defs, b.key));
  const result: CustomFilterResult = { accepted: {}, rejected: [] };
  for (const { key, value } of ordered) {
    const def = byKey.get(key);
    if (!def) {
      result.rejected.push({ key, reason: "Unknown field" });
    } else if (def.archived || !def.aiFillable) {
      result.rejected.push({ key, reason: "Field is not AI-fillable" });
    } else {
      const preferred = def.dependsOn ? optionsFor(def, defs, { ...current, ...result.accepted }) : [];
      const typed = coerce(def, value, preferred);
      if (typed === null) result.rejected.push({ key, reason: `Invalid ${def.type} value` });
      else result.accepted[key] = typed;
    }
  }
  const chain = validateChain(defs, result.accepted, current);
  result.accepted = chain.accepted;
  result.rejected.push(...chain.dropped);
  return result;
}

// ---------------------------------------------------------------------------
// Team routing: may the AI move this ticket to the team it picked?
// ---------------------------------------------------------------------------

export type TeamForGuard = { id: string; name: string; archived?: boolean };

export type TeamRoutingResult = { teamId: string | null; rejected?: string };

/**
 * The team the AI may move a ticket to, or null to leave it (with a reason
 * when the AI asked for something it may not do). Rule 8: the team is only a
 * ticket field. The AI picks among active teams; it never creates teams or
 * changes membership, and a ticket a person or workflow already moved off
 * the default team stays where they put it.
 */
export function filterAiTeam(
  proposed: string | null | undefined,
  context: { enabled: boolean; teams: TeamForGuard[]; currentTeamId: string | null; defaultTeamId: string | null },
): TeamRoutingResult {
  const value = proposed?.trim();
  if (!value) return { teamId: null };
  if (!context.enabled) return { teamId: null, rejected: "Department routing is turned off" };
  if (context.currentTeamId && context.currentTeamId !== context.defaultTeamId) return { teamId: null, rejected: "Already routed" };

  const active = context.teams.filter((t) => !t.archived);
  // An id, or a name that only one active team has (models sometimes answer with the name).
  const byName = active.filter((t) => t.name.toLowerCase() === value.toLowerCase());
  const team = active.find((t) => t.id === value) ?? (byName.length === 1 ? byName[0] : undefined);
  if (!team) return { teamId: null, rejected: "Not an active department" };
  if (team.id === context.currentTeamId) return { teamId: null };
  return { teamId: team.id };
}
