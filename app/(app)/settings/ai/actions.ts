"use server";

// Server actions for Settings > AI (also used by the setup wizard's AI step).
// They only turn form data into service calls; rules live in lib/services/ai.ts.

import { revalidatePath } from "next/cache";
import { getCurrentActor } from "@/lib/auth/session";
import { AppError, ValidationFailed } from "@/lib/errors";
import * as ai from "@/lib/services/ai";
import * as suggestionSettings from "@/lib/services/suggestion-settings";

export type AiFormState = {
  error: string | null;
  issues: Record<string, string>;
  saved: ai.AiSettingsView | null;
  /** The suggestion settings as saved (Settings > AI only; the setup wizard doesn't show them). */
  savedSuggestions?: suggestionSettings.SuggestionSettingsView | null;
};

function readPrices(form: FormData): Record<string, { input: number; output: number }> {
  const prices: Record<string, { input: number; output: number }> = {};
  for (let i = 0; form.has(`price_model_${i}`); i++) {
    const model = String(form.get(`price_model_${i}`) ?? "").trim();
    const input = Number(form.get(`price_in_${i}`));
    const output = Number(form.get(`price_out_${i}`));
    // Blank rows are skipped; the service validates the numbers.
    if (model && form.get(`price_in_${i}`) !== "" && form.get(`price_out_${i}`) !== "") prices[model] = { input, output };
  }
  return prices;
}

export async function saveAiSettingsAction(_prev: AiFormState, form: FormData): Promise<AiFormState> {
  const actor = await getCurrentActor();
  if (!actor) return { error: "Sign in again to save settings.", issues: {}, saved: null };

  const provider = String(form.get("provider") ?? "");
  try {
    const saved = await ai.saveAiSettings(actor, {
      provider: provider === "openai" || provider === "anthropic" ? provider : null,
      model: String(form.get("model") ?? "") || null,
      apiKey: String(form.get("apiKey") ?? "") || undefined,
      removeKey: form.get("removeKey") === "on",
      autoSend: form.get("autoSend") === "on",
      autoSendThreshold: Number(form.get("autoSendThreshold") ?? 0.8),
      routeToTeam: form.get("routeToTeam") === "on",
      prices: readPrices(form),
    });
    // The suggestion switches are their own setting, saved only when the form showed them.
    const savedSuggestions = form.has("suggestionsShown")
      ? await suggestionSettings.saveSuggestionSettings(actor, {
          suggestDuplicates: form.get("suggestDuplicates") === "on",
          suggestSplits: form.get("suggestSplits") === "on",
          mergeThreshold: Number(form.get("mergeThreshold") ?? 0.75),
        })
      : null;
    revalidatePath("/settings/ai");
    return { error: null, issues: {}, saved, savedSuggestions };
  } catch (err) {
    if (err instanceof ValidationFailed) return { error: "Check the highlighted fields.", issues: err.issues, saved: null };
    if (err instanceof AppError) return { error: err.message, issues: {}, saved: null };
    throw err;
  }
}

export async function testAiConnectionAction(input: {
  provider: string;
  model: string;
  apiKey: string;
}): Promise<{ ok: boolean; message: string; latencyMs: number }> {
  const actor = await getCurrentActor();
  if (!actor) return { ok: false, message: "Sign in again to test the connection.", latencyMs: 0 };
  if (input.provider !== "openai" && input.provider !== "anthropic") {
    return { ok: false, message: "Choose OpenAI or Anthropic first.", latencyMs: 0 };
  }
  try {
    return await ai.testConnection(actor, {
      provider: input.provider,
      model: input.model || null,
      apiKey: input.apiKey || undefined,
    });
  } catch (err) {
    if (err instanceof AppError) return { ok: false, message: err.message, latencyMs: 0 };
    throw err;
  }
}
