// The AI provider contract.
//
// Admins bring their own OpenAI or Anthropic key. Every AI step asks the
// registry for a provider and then for a model, so adding a provider later
// (OpenRouter, Azure OpenAI) is one new file.
//
// "mock" is the keyless test provider (lib/ai/mock-provider.ts). It is chosen
// with the AI_PROVIDER=mock env var and never shown in settings.

import type { LanguageModel } from "ai";

export type AIProviderId = "openai" | "anthropic" | "openrouter" | "mock";

export interface AIProvider {
  id: AIProviderId;
  model(modelId: string): LanguageModel;
}
