// The AI provider contract.
//
// Admins bring their own OpenAI or Anthropic key. Every AI step asks the
// registry for a provider and then for a model, so adding a provider later
// (OpenRouter, Azure OpenAI) is one new file.

import type { LanguageModel } from "ai";

export type AIProviderId = "openai" | "anthropic" | "openrouter";

export interface AIProvider {
  id: AIProviderId;
  model(modelId: string): LanguageModel;
}
