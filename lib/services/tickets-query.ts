// Small pure helpers for listing tickets, kept apart so they can be unit-tested.

/**
 * Cursor pagination: the cursor is the last row's (created_at, id), encoded
 * so callers treat it as an opaque string. created_at is kept as Postgres
 * text, not a JS Date, because Postgres stores microseconds and a Date would
 * round them off, which could skip or repeat rows between pages.
 */
export type TicketCursor = { createdAt: string; id: string };

export function encodeCursor(cursor: TicketCursor): string {
  return Buffer.from(JSON.stringify([cursor.createdAt, cursor.id])).toString("base64url");
}

export function decodeCursor(value: string): TicketCursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [createdAt, id] = parsed;
    if (typeof createdAt !== "string" || Number.isNaN(Date.parse(createdAt))) return null;
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

/**
 * Escape a search term for ILIKE, so "50%" or "file_name" match literally
 * instead of acting as wildcards. Postgres's default escape character is "\".
 */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (char) => "\\" + char);
}
