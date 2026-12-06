// /settings/ai: provider, key, model, auto-send, suggestions and prices (admins only).

import type { Metadata } from "next";
import { connection } from "next/server";
import { AiSettingsForm } from "@/components/ai/ai-settings-form";
import { requireAdmin } from "@/lib/auth/session";
import * as ai from "@/lib/services/ai";
import * as suggestionSettings from "@/lib/services/suggestion-settings";
import { saveAiSettingsAction, testAiConnectionAction } from "./actions";

export const metadata: Metadata = { title: "AI settings" };
export const instant = false;

export default async function AiSettingsPage() {
  await connection();
  const { actor } = await requireAdmin();
  const [settings, suggestions] = await Promise.all([ai.getAiSettings(actor), suggestionSettings.getSuggestionSettingsView(actor)]);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6 sm:py-8">
      <h1 className="text-2xl">AI</h1>
      <p className="mt-1 mb-5 max-w-xl text-[0.85rem] leading-relaxed text-muted-foreground">
        Bring your own OpenAI or Anthropic key. The AI triages new tickets, fills fields marked &ldquo;AI may fill&rdquo;,
        and drafts replies. Without a key, Unseat works as a plain helpdesk.
      </p>
      <AiSettingsForm initial={settings} suggestions={suggestions} saveAction={saveAiSettingsAction} testAction={testAiConnectionAction} />
    </div>
  );
}
