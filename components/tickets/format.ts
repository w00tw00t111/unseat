// Date formatting for the inbox and ticket page.

/** "just now", "5m", "3h", "2d", then a short date. Short because the inbox is dense. */
export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric" });
}

/**
 * Full date and time, for tooltips and the timeline. Pages render on the
 * server, so we pass the helpdesk's time zone (Settings) rather than rely on
 * the server's, which is UTC on most hosts.
 */
export function fullDate(iso: string, timeZone?: string): string {
  return new Date(iso).toLocaleString("en", { dateStyle: "medium", timeStyle: "short", timeZone });
}
