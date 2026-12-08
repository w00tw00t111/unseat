// Canned responses: the types and pure helpers the picker, the "/" menu and
// the settings page share. No database here, so it runs in the browser and
// in unit tests alike.

export type CannedScope = "everyone" | "team" | "personal";
export type CannedUseFor = "reply" | "note" | "both";

export type CannedResponseDto = {
  id: string;
  title: string;
  category: string | null;
  shortcut: string | null;
  bodyHtml: string;
  /** The words alone, for search and the list's one-line preview. */
  bodyText: string;
  scope: CannedScope;
  teamId: string | null;
  /** "IT › Network" for a department response. */
  teamLabel: string | null;
  useFor: CannedUseFor;
  useCount: number;
  /** When anyone last inserted it (settings: "unused in 90 days"). */
  lastUsedAt: string | null;
  /** When the viewer last inserted it (their "Recent" list). */
  myLastUsedAt: string | null;
  /** A personal response its owner asked admins to share. */
  suggested: boolean;
  /** Who suggested it (admins see this on others' suggestions). */
  ownerName: string | null;
  /** True when it's the viewer's own personal response. */
  mine: boolean;
  archived: boolean;
  favorite: boolean;
  /** Whether the viewer may change it (their own, or an admin on a shared one). */
  canEdit: boolean;
  updatedAt: string;
};

export type RenderResult = {
  /** Cleaned HTML with the ticket's values filled in; {{cursor}} is left for the editor. */
  html: string;
  /** Placeholders with no value on this ticket and no fallback ("requester.first_name"). */
  missing: string[];
};

/** Where {{cursor}} was, after the response is inserted. Never typed by anyone. */
export const CURSOR_MARK = "⁣⁣cursor⁣⁣";
const CURSOR_PLACEHOLDER = /\{\{\s*cursor\s*\}\}/i;

/** Swaps the first {{cursor}} for the mark (and drops any others). */
export function markCursor(html: string): string {
  const first = html.replace(CURSOR_PLACEHOLDER, CURSOR_MARK);
  return first.replace(new RegExp(CURSOR_PLACEHOLDER.source, "gi"), "");
}

/** The response, as the viewer reads it in a list: "Everyone", "IT › Network", "Personal". */
export function scopeLabel(r: Pick<CannedResponseDto, "scope" | "teamLabel">): string {
  if (r.scope === "everyone") return "Everyone";
  if (r.scope === "team") return r.teamLabel ?? "Department";
  return "Personal";
}

/** Responses that fit what's being written: a reply, or an internal note. */
export function fitsMode(r: Pick<CannedResponseDto, "useFor">, mode: "reply" | "note"): boolean {
  return r.useFor === "both" || r.useFor === mode;
}

export type PickerFilter = "all" | "favorites" | "recent" | "mine" | "everyone" | `team:${string}`;

/** Narrows the list to one filter of the picker's left column. */
export function applyFilter(list: readonly CannedResponseDto[], filter: PickerFilter): CannedResponseDto[] {
  switch (filter) {
    case "all":
      return [...list];
    case "favorites":
      return list.filter((r) => r.favorite);
    case "recent":
      return list
        .filter((r) => r.myLastUsedAt)
        .sort((a, b) => (b.myLastUsedAt ?? "").localeCompare(a.myLastUsedAt ?? ""))
        .slice(0, 10);
    case "mine":
      return list.filter((r) => r.mine);
    case "everyone":
      return list.filter((r) => r.scope === "everyone");
    default: {
      const teamId = filter.slice("team:".length);
      return list.filter((r) => r.scope === "team" && r.teamId === teamId);
    }
  }
}

/**
 * Search: every word typed must appear in the shortcut, title, category or
 * text. Best first: an exact shortcut, then a shortcut or title that starts
 * with the words, then favourites, then the most used.
 */
export function searchResponses(list: readonly CannedResponseDto[], query: string): CannedResponseDto[] {
  const q = query.trim().toLowerCase().replace(/^\//, "");
  const words = q.split(/\s+/).filter(Boolean);
  const matches = words.length
    ? list.filter((r) => {
        const hay = [r.shortcut ?? "", r.title, r.category ?? "", r.bodyText].join(" ").toLowerCase();
        return words.every((w) => hay.includes(w));
      })
    : [...list];
  const rank = (r: CannedResponseDto) => {
    if (!q) return 0;
    if (r.shortcut?.toLowerCase() === q) return 3;
    if (r.shortcut?.toLowerCase().startsWith(q) || r.title.toLowerCase().startsWith(q)) return 2;
    if (r.title.toLowerCase().includes(q)) return 1;
    return 0;
  };
  return matches.sort(
    (a, b) => rank(b) - rank(a) || Number(b.favorite) - Number(a.favorite) || b.useCount - a.useCount || a.title.localeCompare(b.title),
  );
}

/** The departments that have responses in this list, for the picker's filters. */
export function teamsInList(list: readonly CannedResponseDto[]): { id: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const r of list) if (r.scope === "team" && r.teamId && !seen.has(r.teamId)) seen.set(r.teamId, r.teamLabel ?? "Department");
  return [...seen].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label));
}

/** Categories already in use, for the editor's suggestions. */
export function categoriesInList(list: readonly CannedResponseDto[]): string[] {
  return [...new Set(list.map((r) => r.category?.trim()).filter((c): c is string => Boolean(c)))].sort((a, b) => a.localeCompare(b));
}

/** "requester.first_name" → "requester first name", for the "no value" notice. */
export function placeholderLabel(placeholder: string): string {
  return placeholder.replace(/[._]/g, " ");
}

/** A shortcut as typed ("Password Reset!") turned into a slug ("password-reset"). */
export function toShortcut(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}
