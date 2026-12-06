// Settings > AI, "Suggestions": the two switches and the merge threshold
// (spec 8.3). Stored in the settings table under `aiSuggestions` (Rule 3).

import "server-only";
import { z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { getDb } from "@/lib/db/client";
import { getSetting, setSetting, writeAdminEvent } from "@/lib/settings";
import { parseInput } from "./shared";
import type { SuggestionSettings } from "./suggestions-propose";

export const SaveSuggestionSettingsInput = z.object({
  suggestDuplicates: z.boolean(),
  suggestSplits: z.boolean(),
  mergeThreshold: z.number().min(0.5, "Use at least 50%").max(1),
});

export type SuggestionSettingsView = SuggestionSettings;

export async function getSuggestionSettingsView(actor: Actor): Promise<SuggestionSettingsView> {
  assertCan(actor, "settings.manage");
  return getSetting("aiSuggestions");
}

export async function saveSuggestionSettings(actor: Actor, input: z.input<typeof SaveSuggestionSettingsInput>): Promise<SuggestionSettings> {
  assertCan(actor, "settings.manage");
  const after = parseInput(SaveSuggestionSettingsInput, input);
  const before = await getSetting("aiSuggestions");
  if (JSON.stringify(before) === JSON.stringify(after)) return after;
  await getDb().transaction(async (tx) => {
    await setSetting("aiSuggestions", after, tx);
    await writeAdminEvent(tx, actor, { type: "settings_updated", entity: "settings", entityId: "aiSuggestions", oldValue: before, newValue: after });
  });
  return after;
}
