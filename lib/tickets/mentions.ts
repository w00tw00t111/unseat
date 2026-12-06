// @mentions in internal notes: "@Kim Agent" or "@kim" adds that agent to the
// ticket as a collaborator, so they can see it and get an email. Pure, so
// it's easy to test and the note editor could reuse it later.

export type Mentionable = { id: string; name: string; email: string };

/** A letter, digit or one of the characters an email address may hold before "@". */
const WORD_BEFORE = /[\p{L}\p{N}._%+-]/u;
const WORD_AFTER = /[\p{L}\p{N}]/u;

/**
 * The people mentioned in a note, each once. An "@" counts only at the start
 * or after a space or punctuation, so email addresses ("ana@acme.example")
 * never mention anyone. After it comes a full name or the part of the
 * person's email before "@", matched case-insensitively and ending at a
 * word boundary. The longest match wins, so "@Kim Agent" means Kim Agent and
 * not someone called Kim.
 */
export function findMentions(text: string, people: readonly Mentionable[]): string[] {
  const candidates = people
    .flatMap((p) => [
      { id: p.id, key: p.name.trim().toLowerCase() },
      { id: p.id, key: p.email.split("@")[0].trim().toLowerCase() },
    ])
    .filter((c) => c.key.length > 0)
    .sort((a, b) => b.key.length - a.key.length);

  const lower = text.toLowerCase();
  const found = new Set<string>();
  for (let at = lower.indexOf("@"); at !== -1; at = lower.indexOf("@", at + 1)) {
    if (at > 0 && WORD_BEFORE.test(lower[at - 1])) continue;
    const rest = lower.slice(at + 1);
    const hit = candidates.find((c) => rest.startsWith(c.key) && !WORD_AFTER.test(rest.charAt(c.key.length)));
    if (hit) found.add(hit.id);
  }
  return [...found];
}
