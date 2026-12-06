// A pretend AI provider that returns canned answers.
//
// Tests, CI, e2e runs and keyless demos use it (set AI_PROVIDER=mock), so the
// whole pipeline runs without an API key and without spending money. It reads
// the same prompts a real model gets and picks a fixture with simple keyword
// rules, which makes the demo believable and the tests deterministic.
//
// It is never offered in the settings screen.

import type { LanguageModel } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { AIProvider } from "./provider";

type Prompt = { system: string; user: string };

/** Builds a model that answers every call with respond(prompt), as JSON. */
export function fixtureModel(respond: (prompt: Prompt) => unknown, modelId = "mock-model"): LanguageModel {
  return new MockLanguageModelV4({
    provider: "mock",
    modelId,
    doGenerate: async (options) => {
      let system = "";
      let user = "";
      for (const message of options.prompt) {
        if (message.role === "system") system += message.content;
        if (message.role === "user") {
          for (const part of message.content) if (part.type === "text") user += part.text;
        }
      }
      const text = JSON.stringify(respond({ system, user }));
      // Rough token counts (4 characters per token) so cost reports have numbers.
      const inTokens = Math.ceil((system.length + user.length) / 4);
      const outTokens = Math.ceil(text.length / 4);
      return {
        content: [{ type: "text", text }],
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: { total: inTokens, noCache: inTokens, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: outTokens, text: outTokens, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
}

// ---------------------------------------------------------------------------
// Fixture rules
// ---------------------------------------------------------------------------

/** The customer's own words (inside the untrusted blocks). */
function customerText(user: string): string {
  const blocks = [...user.matchAll(/<untrusted_customer_text[^>]*>([\s\S]*?)<\/untrusted_customer_text>/g)];
  return blocks.map((b) => b[1]).join("\n").trim();
}

const HARDWARE = /laptop|screen|keyboard|broken|cracked|won'?t (turn on|boot|start)|hardware|monitor|spilled/i;
const ACCESS = /password|locked out|log ?in|sign ?in|mfa|two-factor|authenticator/i;
const NETWORK = /vpn|wi-?fi|network|internet|connect/i;
const PRINTING = /printer|print|scan/i;

type MockOption = string | { value: string; children?: Record<string, MockOption[]> };
type MockTeam = { id: string; name: string; children?: MockTeam[] };

function triage(user: string) {
  const text = customerText(user);
  const subject = /Subject: (.*)/.exec(text)?.[1]?.trim() ?? "";
  let category = "General";
  let query = subject || text.slice(0, 80);
  let priority: "low" | "normal" | "high" | "urgent" = "normal";
  if (HARDWARE.test(text)) [category, query, priority] = ["Hardware", "broken laptop repair or replacement", "high"];
  else if (ACCESS.test(text)) [category, query] = ["Access", "reset password"];
  else if (NETWORK.test(text)) [category, query] = ["Network", "vpn connection"];
  else if (PRINTING.test(text)) [category, query] = ["Printing", "printer"];
  if (/urgent|asap|outage|down for everyone/i.test(text)) priority = "urgent";

  // Fill a dropdown when one of its options is mentioned in the email.
  const fieldsJson = /Fillable fields \(JSON\): (.*)/.exec(user)?.[1] ?? "[]";
  let fields: { key: string; type: string; options?: MockOption[] }[] = [];
  try {
    fields = JSON.parse(fieldsJson);
  } catch {
    fields = [];
  }
  // Dependent dropdowns arrive as a tree (each Make lists its Models under
  // `children`). Like a careless model, the mock picks any mentioned value for
  // each level, even one under a different parent: the guard must catch that.
  const choices = new Map<string, string[]>();
  const collect = (key: string, options: MockOption[]) => {
    for (const option of options) {
      const value = typeof option === "string" ? option : option.value;
      choices.set(key, [...new Set([...(choices.get(key) ?? []), value])]);
      if (typeof option !== "string") for (const [childKey, under] of Object.entries(option.children ?? {})) collect(childKey, under);
    }
  };
  for (const field of fields) if (field.type === "dropdown" && Array.isArray(field.options)) collect(field.key, field.options);
  const custom: { key: string; value: string }[] = [];
  for (const [key, values] of choices) {
    const hit = values.find((o) => new RegExp(`\\b${o.replace(/[^a-z0-9]/gi, ".?")}\\b`, "i").test(text));
    if (hit) custom.push({ key, value: hit });
  }

  // Route to a department named in the email (the most specific one), when a list is given.
  let teams: MockTeam[] = [];
  try {
    teams = JSON.parse(/Departments \(JSON\): (.*)/.exec(user)?.[1] ?? "[]");
  } catch {
    teams = [];
  }
  const flat: MockTeam[] = [];
  const walk = (list: MockTeam[]) => list.forEach((t) => (flat.push(t), walk(t.children ?? [])));
  walk(teams);
  // Case-sensitive, so a department called "IT" doesn't match the word "it".
  const named = flat.filter((t) => new RegExp(`\\b${t.name.replace(/[^a-z0-9]/gi, ".?")}\\b`).test(text));
  const department_id = named.length ? named[named.length - 1].id : null;

  return {
    department_id,
    category,
    priority,
    urgency_reason: priority === "normal" ? "Routine request." : `Customer is blocked (${category.toLowerCase()}).`,
    language: "en",
    custom,
    search_query: query,
    issues: issues(text),
  };
}

function classify(text: string): string {
  if (HARDWARE.test(text)) return "Hardware";
  if (ACCESS.test(text)) return "Access";
  if (NETWORK.test(text)) return "Network";
  if (PRINTING.test(text)) return "Printing";
  return "General";
}

const GREETING = /^(hi|hello|hey|dear|thanks|thank you|cheers|regards|best|kind regards)\b/i;
const ANOTHER_REQUEST = /^(also|separately|another thing|one more thing)\b[,:]?\s*/i;

/**
 * Multi-issue emails: a paragraph starting "Also," (or "Separately", "One
 * more thing") is another request. Excerpts are whole paragraphs copied from
 * the email, so they pass the substring check like a careful model's would.
 */
function issues(text: string) {
  const body = text.replace(/^Subject: .*\n?/, "");
  const paragraphs = body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p && !GREETING.test(p));
  const extra = paragraphs.filter((p, i) => i > 0 && ANOTHER_REQUEST.test(p));
  if (!extra.length || !paragraphs[0] || extra.includes(paragraphs[0])) return [];
  const title = (p: string) => {
    const start = p.replace(ANOTHER_REQUEST, "").split(/\s+/).slice(0, 7).join(" ").replace(/[.,!?;:]+$/, "");
    return (start.charAt(0).toUpperCase() + start.slice(1)).slice(0, 120);
  };
  return [paragraphs[0], ...extra].map((p) => ({ title: title(p), excerpt: p, category: classify(p), priority: null }));
}

const STOPWORDS = new Set(["the", "and", "for", "with", "not", "can", "cant", "won", "keeps", "again", "still", "our", "from", "this", "that"]);
const wordSet = (text: string) => new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOPWORDS.has(w)));

/**
 * Likely duplicates: compares subject words with each candidate's. Most of
 * the words shared means a duplicate, some means related. The number comes
 * from our own "Candidate #N" line, outside the customer's text.
 */
function related(user: string) {
  const subjectOf = (block: string) => /Subject: (.*)/.exec(block)?.[1] ?? "";
  const newBlock = /<untrusted_customer_text label="new ticket">([\s\S]*?)<\/untrusted_customer_text>/.exec(user)?.[1] ?? "";
  const mine = wordSet(subjectOf(newBlock));
  const matches = [...user.matchAll(/Candidate #(\d+) [^\n]*\n<untrusted_customer_text[^>]*>([\s\S]*?)<\/untrusted_customer_text>/g)]
    .map((m) => {
      const theirs = wordSet(subjectOf(m[2]));
      const shared = [...mine].filter((w) => theirs.has(w)).length;
      const overlap = shared / Math.max(1, Math.min(mine.size, theirs.size));
      return { ticketNumber: Number(m[1]), overlap };
    })
    .filter((m) => m.overlap >= 0.34)
    .sort((a, b) => b.overlap - a.overlap)
    .slice(0, 3)
    .map((m) =>
      m.overlap >= 0.6
        ? { ticketNumber: m.ticketNumber, relation: "duplicate" as const, confidence: 0.9, reason: "Same problem reported in both subjects." }
        : { ticketNumber: m.ticketNumber, relation: "related" as const, confidence: 0.6, reason: "The subjects mention the same thing." },
    );
  return { matches };
}

function summary(user: string) {
  const text = customerText(user).replace(/Subject: .*\n?/g, "").replace(/\s+/g, " ").trim();
  const first = text.split(/(?<=[.!?])\s/).slice(0, 2).join(" ");
  return { summary: (first || "Customer request.").slice(0, 300) };
}

function articles(user: string) {
  return [...user.matchAll(/<article id="([^"]+)" title="([^"]*)">\n([\s\S]*?)\n<\/article>/g)].map((m) => ({
    id: m[1],
    title: m[2],
    body: m[3],
  }));
}

function answer(user: string) {
  const text = customerText(user);
  const found = articles(user);
  if (HARDWARE.test(text) || found.length === 0) {
    return {
      decision: "handoff",
      answer_md: null,
      cited_article_ids: [],
      confidence: 0.3,
      reason: found.length ? "Physical hardware problem needs an agent." : "No article covers this.",
    };
  }
  const best = found[0];
  const steps = best.body.split("\n").filter((l) => /^\s*(\d+[.)]|[-*])\s/.test(l)).slice(0, 6);
  return {
    decision: "answer",
    answer_md: `Hi,\n\nThanks for reaching out. Here is how to sort this out, from our guide "${best.title}":\n\n${steps.join("\n") || best.body.slice(0, 600)}\n\nReply to this email if that doesn't solve it and a person will help.`,
    cited_article_ids: [best.id],
    confidence: 0.92,
    reason: `The article "${best.title}" covers this question.`,
  };
}

function draft(user: string) {
  const agentsJson = /Agents \(JSON\): (.*)/.exec(user)?.[1] ?? "[]";
  let agents: { id: string; name: string }[] = [];
  try {
    agents = JSON.parse(agentsJson);
  } catch {
    agents = [];
  }
  return {
    draft_md:
      "Hi,\n\nThanks for letting us know, and sorry about the trouble. We've logged this and a member of the IT team will follow up today with next steps.\n\nCould you reply with your device's asset tag, if you have it?\n\nBest regards,\nIT Support",
    suggested_assignee_id: agents[0]?.id ?? null,
    reason: agents[0] ? `${agents[0].name} is available.` : "No agents listed.",
  };
}

function improveReply(user: string) {
  const reply = user.split("Agent's reply to improve:\n")[1]?.trim() ?? "";
  const body = reply.charAt(0).toUpperCase() + reply.slice(1);
  return { reply_md: `Hi,\n\n${body}${/[.!?]$/.test(body) ? "" : "."}\n\nBest regards,\nIT Support` };
}

/** Picks the fixture from the "Task: <step>." line every system prompt starts with. */
export function respondWithFixture({ system, user }: Prompt): unknown {
  const task = /Task: (\w+)/.exec(system)?.[1];
  switch (task) {
    case "triage":
      return triage(user);
    case "summary":
      return summary(user);
    case "related":
      return related(user);
    case "answer":
      return answer(user);
    case "draft":
      return draft(user);
    case "improve_reply":
      return improveReply(user);
    default:
      throw new Error(`Mock provider has no fixture for task "${task}"`);
  }
}

export const mockProvider: AIProvider = {
  id: "mock",
  model: (modelId: string) => fixtureModel(respondWithFixture, modelId),
};
