// Provider names, default models and starting prices: plain data with no
// SDK imports, so the settings form (a client component) can use it without
// shipping the AI SDKs to the browser.

/** Providers an admin can pick in settings. */
export const SELECTABLE_PROVIDERS = ["openai", "anthropic"] as const;
export type SelectableProvider = (typeof SELECTABLE_PROVIDERS)[number];

type ProviderInfo = {
  label: string;
  /** Small, fast and cheap: the default for triage-style work. */
  defaultModel: string;
  /** Suggestions for the model picker. Admins may type any model id. */
  models: string[];
  keyHint: string;
};

export const PROVIDER_INFO: Record<SelectableProvider, ProviderInfo> = {
  openai: {
    label: "OpenAI",
    defaultModel: "gpt-5.4-mini",
    models: ["gpt-5.4-mini", "gpt-5.4-nano", "gpt-5.4", "gpt-5.5"],
    keyHint: "sk-...",
  },
  anthropic: {
    label: "Anthropic",
    defaultModel: "claude-haiku-5-5",
    models: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"],
    keyHint: "sk-ant-...",
  },
};

/**
 * Starting prices in US dollars per million tokens, used for the "AI cost per
 * ticket" report. Admins can edit them in Settings > AI because prices change.
 * Anthropic prices checked 2026-12-05 (first-party API list prices). OpenAI
 * models start without a price: the admin adds it from openai.com/api/pricing,
 * and until then cost reports show tokens only.
 */
export const DEFAULT_PRICES: Record<string, { input: number; output: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
};
