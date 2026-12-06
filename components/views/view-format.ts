// Small pure helpers for showing saved views (no database), so they can be unit tested.

/** "999+" above 999, so the sidebar column never grows. */
export function formatViewCount(count: number): string {
  return count > 999 ? "999+" : String(count);
}

/** The view Tickets opens when no view is in the URL: the person's default, else the first one not hidden. */
export function defaultViewId(list: { id: string; hidden: boolean; isDefault: boolean }[]): string | null {
  return (list.find((v) => v.isDefault && !v.hidden) ?? list.find((v) => !v.hidden))?.id ?? null;
}
