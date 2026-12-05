// Provider registry: turns "openai + key" into something that makes models.
//
// The provider, model and (encrypted) key come from the settings table, never
// from build-time env vars (Rule 3), so one Docker image serves any install.

import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import type { AIProvider, AIProviderId } from "./provider";
import { mockProvider } from "./mock-provider";

export { DEFAULT_PRICES, PROVIDER_INFO, SELECTABLE_PROVIDERS, type SelectableProvider } from "./provider-info";

/** True when the env asks for the keyless mock provider (tests, CI, demos). */
export function mockRequested(): boolean {
  return process.env.AI_PROVIDER === "mock";
}

export function createProvider(id: AIProviderId, apiKey: string): AIProvider {
  switch (id) {
    case "openai": {
      const openai = createOpenAI({ apiKey });
      return { id, model: (modelId) => openai(modelId) };
    }
    case "anthropic": {
      const anthropic = createAnthropic({ apiKey });
      return { id, model: (modelId) => anthropic(modelId) };
    }
    case "mock":
      return mockProvider;
    default:
      throw new Error(`AI provider "${id}" is not available yet`);
  }
}
