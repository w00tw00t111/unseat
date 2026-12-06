// Every setting the app stores, with its shape and default.
//
// Rule 3: settings live in the database (the `settings` table, one row per
// key, value as JSON), not in NEXT_PUBLIC_* env vars, so one Docker image can
// serve any install. To add a setting, add an entry here: a zod schema (which
// checks the stored JSON when it's read back) and a default for installs that
// haven't saved it yet.

import { z } from "zod";

/** An encrypted secret plus its last 4 characters for display (Rule 10). */
export const StoredSecret = z.object({
  /** From encryptSecret() in lib/crypto. Never sent to the browser. */
  ciphertext: z.string().min(1),
  last4: z.string().max(4),
});
export type StoredSecret = z.infer<typeof StoredSecret>;

export const OrgSettings = z.object({
  name: z.string(),
  /**
   * Older fallback for the support address. The default `mailboxes` row is
   * the source of truth (written by /setup and /settings/general).
   */
  supportAddress: z.string().nullable().default(null),
  /** IANA time zone, e.g. "Europe/London". Used for business hours and reports. */
  timezone: z.string().default("UTC"),
});

export const BrandingSettings = z.object({
  /** Name shown in the app header and on emails, e.g. "Acme IT Help". Falls back to the org name. */
  helpdeskName: z.string().nullable(),
});

export const AiSettings = z.object({
  provider: z.enum(["openai", "anthropic"]).nullable(),
  model: z.string().nullable(),
  /** Admins must turn this on before the AI may send replies by itself (Rule 8). */
  autoSend: z.boolean(),
  /** Minimum confidence (0 to 1) for an automatic reply. */
  autoSendThreshold: z.number().min(0).max(1),
  /** Admins turn this on to let triage move a ticket to a team (a ticket field only, Rule 8). */
  routeToTeam: z.boolean().default(false),
  apiKey: StoredSecret.nullable(),
  /** Admin overrides of model prices, dollars per 1M tokens, keyed by model id. Defaults live in lib/ai. */
  prices: z
    .record(z.string().min(1), z.object({ input: z.number().min(0), output: z.number().min(0) }))
    .default({}),
});

/**
 * AI suggestions (v1.3): likely duplicates and emails with several requests.
 * Kept apart from `ai` so saving the provider form never resets them. The AI
 * only proposes; a person approves every merge or split (Rule 8).
 */
export const AiSuggestionSettings = z.object({
  /** Look for open tickets that may be the same issue after triage. */
  suggestDuplicates: z.boolean().default(true),
  /** Offer to split an email that asks for several unrelated things. */
  suggestSplits: z.boolean().default(true),
  /** A "duplicate" this confident (0 to 1) becomes a merge suggestion; below it, a link suggestion. */
  mergeThreshold: z.number().min(0).max(1).default(0.75),
});

export const SetupSettings = z.object({
  /** ISO timestamp of when the first admin finished /setup. */
  completedAt: z.string().nullable(),
  demoData: z.boolean(),
});

/**
 * Settings, Reporting (v1.4): bookkeeping about the read-only reporting role.
 * The password is never stored anywhere; Postgres keeps only its SCRAM
 * verifier. Whether personal data is shared is read from Postgres itself.
 */
export const ReportingAccessSettings = z.object({
  /** ISO timestamps of when Unseat created the role and last set its password. */
  createdAt: z.string().nullable(),
  rotatedAt: z.string().nullable(),
  /** What the admin last chose for the reporting_pii views. */
  piiShared: z.boolean(),
  /** ISO timestamp the password stops working (Postgres "valid until"), or null. */
  expiresAt: z.string().nullable().default(null),
});

type Definition<S extends z.ZodType> = {
  schema: S;
  default: z.infer<S>;
  /**
   * For settings that hold encrypted values: return the value with every
   * ciphertext passed through `recrypt`. Used once when a real APP_SECRET
   * replaces the generated fallback, to re-encrypt with the new key.
   */
  mapCiphertexts?: (value: z.infer<S>, recrypt: (ciphertext: string) => string) => z.infer<S>;
};

function define<S extends z.ZodType>(def: Definition<S>): Definition<S> {
  return def;
}

export const SETTINGS = {
  org: define({
    schema: OrgSettings,
    default: { name: "", supportAddress: null, timezone: "UTC" },
  }),
  branding: define({
    schema: BrandingSettings,
    default: { helpdeskName: null },
  }),
  ai: define({
    schema: AiSettings,
    default: { provider: null, model: null, autoSend: false, autoSendThreshold: 0.8, routeToTeam: false, apiKey: null, prices: {} },
    mapCiphertexts: (value, recrypt) =>
      value.apiKey ? { ...value, apiKey: { ...value.apiKey, ciphertext: recrypt(value.apiKey.ciphertext) } } : value,
  }),
  aiSuggestions: define({
    schema: AiSuggestionSettings,
    default: { suggestDuplicates: true, suggestSplits: true, mergeThreshold: 0.75 },
  }),
  reporting: define({
    schema: ReportingAccessSettings,
    default: { createdAt: null, rotatedAt: null, piiShared: false, expiresAt: null },
  }),
  setup: define({
    schema: SetupSettings,
    default: { completedAt: null, demoData: false },
  }),
};

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTINGS)[K]["schema"]>;
