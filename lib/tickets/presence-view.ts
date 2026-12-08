// What the ticket page shows about other people on the same ticket: the eye
// in the header, the "is writing too" line under the reply box and the
// "replied since you opened this" bar. Pure, so it is unit-tested and shared
// by the server (lib/services/presence.ts) and the browser.

export type PresenceState = "viewing" | "replying" | "noting";

export type PresencePerson = { userId: string; name: string; state: PresenceState; since: string };

/** Something on the ticket newer than what the page showed. */
export type NewerActivity = {
  /** The newest such message. */
  messageId: string;
  authorName: string;
  /** reply: a public reply from staff or the AI; note: an internal note; requester: the requester wrote. */
  kind: "reply" | "note" | "requester";
  at: string;
  /** How many new messages in all. */
  count: number;
};

export type BeatResult = {
  /** The database's time, so durations don't depend on the browser's clock. */
  now: string;
  others: PresencePerson[];
  newer: NewerActivity | null;
};

export type PresenceTone = "alone" | "viewing" | "writing";

export type PresenceSummary = {
  tone: PresenceTone;
  /** Short text beside the icon: "" alone, the count when viewing, "Priya is replying" when writing. */
  label: string;
  /** The full sentence, for the tooltip and screen readers. */
  title: string;
};

const isWriting = (p: PresencePerson) => p.state !== "viewing";

/** "Priya", "Priya and Sam", "Priya, Sam and 2 others". */
export function nameList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} others`;
}

/** What one writer is doing, as a short phrase after their name. */
function writingPhrase(writers: PresencePerson[]): string {
  const plural = writers.length > 1;
  if (writers.every((w) => w.state === "replying")) return plural ? "are replying" : "is replying";
  if (writers.every((w) => w.state === "noting")) return plural ? "are writing notes" : "is writing a note";
  return "are writing";
}

/** The eye's state. Someone writing always wins over people only viewing. */
export function presenceSummary(others: PresencePerson[]): PresenceSummary {
  if (others.length === 0) return { tone: "alone", label: "", title: "Only you have this ticket open" };
  const writers = others.filter(isWriting);
  const viewers = others.filter((p) => !isWriting(p));
  const viewing = viewers.length ? `${nameList(viewers.map((p) => p.name))} ${viewers.length > 1 ? "are" : "is"} viewing` : "";
  if (writers.length === 0) return { tone: "viewing", label: String(others.length), title: `${viewing}.` };
  const label = writers.length > 2 ? `${writers.length} people are writing` : `${nameList(writers.map((p) => p.name))} ${writingPhrase(writers)}`;
  return { tone: "writing", label, title: viewing ? `${label}. ${viewing}.` : `${label}.` };
}

/** One person's line in the popover. */
export function stateText(state: PresenceState): string {
  return state === "replying" ? "writing a reply" : state === "noting" ? "writing a note" : "viewing";
}

/** "just now", "3 min", "2 h": how long since an ISO time, by the server's clock. */
export function durationText(sinceIso: string, nowIso: string): string {
  const seconds = Math.max(0, (Date.parse(nowIso) - Date.parse(sinceIso)) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h`;
}

const ago = (sinceIso: string, nowIso: string) => {
  const d = durationText(sinceIso, nowIso);
  return d === "just now" ? "just now" : `${d} ago`;
};

/**
 * The line under the reply box while you are writing and someone else is
 * too, or null. Only people writing count: a viewer can't collide with you.
 */
export function writingAlongside(others: PresencePerson[], mine: PresenceState): string | null {
  if (mine === "viewing") return null;
  const writers = others.filter(isWriting);
  if (writers.length === 0) return null;
  const who = writers.length > 2 ? `${writers.length} people` : nameList(writers.map((p) => p.name));
  const plural = writers.length > 1;
  if (writers.every((w) => w.state === "replying")) return `${who} ${plural ? "are" : "is"} writing a reply too`;
  if (writers.every((w) => w.state === "noting")) return `${who} ${plural ? "are writing notes" : "is writing a note"} too`;
  return `${who} are writing too`;
}

/** "Priya replied 2 min ago", "Quinn wrote just now (and 2 more)". */
export function newerText(newer: NewerActivity, nowIso: string): string {
  const verb = newer.kind === "requester" ? "wrote" : newer.kind === "note" ? "added a note" : "replied";
  const more = newer.count > 1 ? ` (and ${newer.count - 1} more)` : "";
  return `${newer.authorName} ${verb} ${ago(newer.at, nowIso)}${more}`;
}

/** How long typing keeps you "writing" after your last keystroke, with text still in the box. */
export const WRITING_IDLE_MS = 60_000;

/** What your own tab reports, from the reply box. */
export function composerState(mode: "reply" | "note", hasText: boolean, lastTypedAt: number | null, now: number): PresenceState {
  if (!hasText || lastTypedAt === null || now - lastTypedAt >= WRITING_IDLE_MS) return "viewing";
  return mode === "reply" ? "replying" : "noting";
}
