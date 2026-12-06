// Rule 8 guard for multi-issue emails (spec 8.2).
//
// The triage step may say an email holds several separate requests, each with
// an excerpt. A split ticket is opened with that excerpt as the requester's
// message, so it must be the requester's own words: an excerpt is kept only
// if it really appears in the email body. Anything the model paraphrased or
// invented is dropped here, before a suggestion is ever written.

import type { TriageIssue } from "./schemas";

export type AcceptedIssue = {
  title: string;
  /** Copied from the email body itself (never the model's version of it). */
  excerpt: string;
  category: string | null;
  priority: TriageIssue["priority"];
};

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Where the excerpt sits in the body, or null when it isn't there. Exact
 * text first; then the same words with different line breaks or spacing
 * (models often re-wrap lines), returning the body's own slice so the
 * quote is still character for character what the requester wrote.
 */
export function findExcerpt(body: string, excerpt: string): string | null {
  const wanted = excerpt.trim();
  if (!wanted) return null;
  if (body.includes(wanted)) return wanted;
  const words = wanted.split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const match = new RegExp(words.map(escapeRegExp).join("\\s+")).exec(body);
  return match ? match[0] : null;
}

/** The issues whose excerpts are found in the body, deduplicated, in order. */
export function acceptIssues(issues: TriageIssue[], body: string): { accepted: AcceptedIssue[]; rejected: number } {
  const accepted: AcceptedIssue[] = [];
  let rejected = 0;
  for (const issue of issues) {
    const excerpt = findExcerpt(body, issue.excerpt);
    const title = issue.title.trim();
    if (!excerpt || !title || accepted.some((a) => a.excerpt === excerpt)) {
      rejected++;
      continue;
    }
    accepted.push({ title: title.slice(0, 120), excerpt, category: issue.category?.trim() || null, priority: issue.priority ?? null });
  }
  return { accepted, rejected };
}

/**
 * The issues to offer as splits: with two or more accepted, the first stays
 * on the ticket and each other one becomes a suggestion. One issue: nothing.
 */
export function issuesToSplit(issues: TriageIssue[], body: string): { split: AcceptedIssue[]; rejected: number } {
  const { accepted, rejected } = acceptIssues(issues, body);
  return { split: accepted.length >= 2 ? accepted.slice(1) : [], rejected };
}
