// The AI suggestion banner under the ticket header (spec 8.1, 8.2, 13).
//
// One suggestion at a time, newest first: answering it (merge, link,
// dismiss, split) refreshes the page and the next one, if any, takes its
// place. The AI only proposed these; nothing changes until a person clicks.
// Server component: it picks the suggestion, the client parts handle clicks.

import type { SuggestionDto } from "@/lib/services/suggestions";
import { DuplicateSuggestion } from "./duplicate-suggestion";
import { SplitSuggestion } from "./split-suggestion";

export function SuggestionBanner({ number, suggestions, timeZone }: { number: number; suggestions: SuggestionDto[]; timeZone: string }) {
  const current = suggestions[0];
  if (!current) return null;
  const more = suggestions.length - 1;
  // Keyed by the suggestion, so the next one enters fresh instead of morphing.
  if (current.kind === "split") return <SplitSuggestion key={current.messageId} number={number} suggestion={current} more={more} />;
  return <DuplicateSuggestion key={current.actionId} number={number} suggestion={current} more={more} timeZone={timeZone} />;
}
