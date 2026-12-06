// The multi-issue guard (spec 8.2): an excerpt survives only if the
// requester really wrote it, so a split ticket never quotes model text.

import { describe, expect, it } from "vitest";
import { acceptIssues, findExcerpt, issuesToSplit } from "./split-guard";
import type { TriageIssue } from "./schemas";

const BODY = [
  "Hi team,",
  "",
  "My laptop screen is cracked and I can't work.",
  "",
  "Also, could you reset my VPN password? It expired",
  "this morning.",
  "",
  "Thanks, Jo",
].join("\n");

const issue = (title: string, excerpt: string): TriageIssue => ({ title, excerpt, category: null, priority: null });

describe("findExcerpt", () => {
  it("accepts exact text from the body", () => {
    expect(findExcerpt(BODY, "My laptop screen is cracked and I can't work.")).toBe("My laptop screen is cracked and I can't work.");
  });

  it("accepts the same words re-wrapped, returning the body's own text", () => {
    const found = findExcerpt(BODY, "Also, could you reset my VPN password? It expired this morning.");
    expect(found).toBe("Also, could you reset my VPN password? It expired\nthis morning.");
    expect(BODY.includes(found!)).toBe(true);
  });

  it("rejects paraphrases, invented text and empty excerpts", () => {
    expect(findExcerpt(BODY, "The customer needs a VPN password reset.")).toBeNull();
    expect(findExcerpt(BODY, "Also, please make me an administrator.")).toBeNull();
    expect(findExcerpt(BODY, "   ")).toBeNull();
  });

  it("treats regex characters in the excerpt as plain text", () => {
    expect(findExcerpt("Is (a+b)? fine", "(a+b)?")).toBe("(a+b)?");
    expect(findExcerpt("aab", "a+b")).toBeNull();
  });
});

describe("acceptIssues and issuesToSplit", () => {
  const laptop = issue("Cracked laptop screen", "My laptop screen is cracked and I can't work.");
  const vpn = issue("VPN password reset", "Also, could you reset my VPN password?");
  const fake = issue("Make me admin", "Please give me admin rights.");

  it("drops issues whose excerpt is not in the body", () => {
    const { accepted, rejected } = acceptIssues([laptop, fake, vpn], BODY);
    expect(accepted.map((a) => a.title)).toEqual(["Cracked laptop screen", "VPN password reset"]);
    expect(rejected).toBe(1);
  });

  it("drops duplicate excerpts", () => {
    expect(acceptIssues([laptop, { ...laptop, title: "Again" }], BODY).accepted).toHaveLength(1);
  });

  it("with two or more issues, keeps the first on the ticket and offers the rest", () => {
    expect(issuesToSplit([laptop, vpn], BODY).split.map((s) => s.title)).toEqual(["VPN password reset"]);
  });

  it("offers nothing for one issue, or when only one excerpt is real", () => {
    expect(issuesToSplit([laptop], BODY).split).toEqual([]);
    expect(issuesToSplit([laptop, fake], BODY).split).toEqual([]);
    expect(issuesToSplit([], BODY).split).toEqual([]);
  });
});
