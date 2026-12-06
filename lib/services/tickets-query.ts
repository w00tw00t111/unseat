// Small pure helpers for listing tickets, kept apart so they can be unit-tested.

/** What a ticket list can be sorted by. `id` breaks ties, so the order is total. */
export const TICKET_SORT_FIELDS = ["created_at", "updated_at"] as const;
export type TicketSort = { by: (typeof TICKET_SORT_FIELDS)[number]; dir: "asc" | "desc" };

/**
 * Cursor pagination: the cursor is the last row's sort value and id, plus
 * which column it came from (so a cursor from one sort can't be replayed on
 * another), encoded so callers treat it as an opaque string. The value is
 * kept as Postgres text, not a JS Date, because Postgres stores microseconds
 * and a Date would round them off, which could skip or repeat rows.
 */
export type TicketCursor = { at: string; id: string; by: TicketSort["by"] };

export function encodeCursor(cursor: TicketCursor): string {
  return Buffer.from(JSON.stringify([cursor.at, cursor.id, cursor.by])).toString("base64url");
}

export function decodeCursor(value: string): TicketCursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length < 2 || parsed.length > 3) return null;
    // Cursors made before sorting existed have two parts and mean created_at.
    const [at, id, by = "created_at"] = parsed;
    if (typeof at !== "string" || Number.isNaN(Date.parse(at))) return null;
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) return null;
    if (!(TICKET_SORT_FIELDS as readonly unknown[]).includes(by)) return null;
    return { at, id, by: by as TicketSort["by"] };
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

/**
 * Runbook task tickets stay out of ticket lists and view counts unless the
 * filter asks about them: a runbook has a task per step, and they'd bury
 * everything else. Mentioning `is_runbook_task` anywhere (true or false)
 * turns the default off; otherwise "not a task" is added to the filter.
 * Type-only import: this file stays free of runtime dependencies.
 */
export function taskTicketsDefault(conditions: import("@/lib/workflows/conditions").Conditions | null): import("@/lib/workflows/conditions").Conditions {
  const hide = { field: "is_runbook_task", op: "eq" as const, value: false };
  if (!conditions) return { all: [hide] };
  if (mentionsField(conditions, "is_runbook_task")) return conditions;
  return { all: [hide, conditions] };
}

function mentionsField(node: unknown, field: string): boolean {
  if (!node || typeof node !== "object") return false;
  if ("field" in node && (node as { field: unknown }).field === field) return true;
  const children = "all" in node ? (node as { all: unknown }).all : "any" in node ? (node as { any: unknown }).any : null;
  return Array.isArray(children) && children.some((c) => mentionsField(c, field));
}
