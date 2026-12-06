"use client";

// The AI settings form: provider, key, model, connection test, auto-send,
// department routing, merge and split suggestions, and the price table. Used on Settings > AI and embedded in the setup wizard.
//
// The saved key never reaches the browser: the form only knows its last 4
// characters. Leaving the key field empty keeps the saved key.

import { CircleCheck, CircleX, KeyRound, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, useTransition } from "react";
import type { AiFormState } from "@/app/(app)/settings/ai/actions";
import { Field, FormMessage, Input } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { PROVIDER_INFO, SELECTABLE_PROVIDERS, type SelectableProvider } from "@/lib/ai/provider-info";
import type { AiSettingsView } from "@/lib/services/ai";
import type { SuggestionSettingsView } from "@/lib/services/suggestion-settings";
import { cn } from "@/lib/utils";

type SaveAction = (prev: AiFormState, form: FormData) => Promise<AiFormState>;
type TestAction = (input: { provider: string; model: string; apiKey: string }) => Promise<{ ok: boolean; message: string; latencyMs: number }>;

const CARD = "grid gap-4 rounded-xl border bg-card p-4 sm:p-5";

export function AiSettingsForm({
  initial,
  suggestions,
  saveAction,
  testAction,
  submitLabel = "Save AI settings",
  nextHref,
}: {
  initial: AiSettingsView;
  /** Settings > AI shows the suggestion switches; the setup wizard leaves them at their defaults. */
  suggestions?: SuggestionSettingsView;
  saveAction: SaveAction;
  testAction: TestAction;
  submitLabel?: string;
  /** Where to go after a successful save (the setup wizard's next step). Stays on the page when unset. */
  nextHref?: string;
}) {
  const [state, formAction, pending] = useActionState(saveAction, { error: null, issues: {}, saved: null });
  const router = useRouter();

  // Navigation is a side effect, so it runs after the render that shows the save.
  useEffect(() => {
    if (state.saved && nextHref) router.push(nextHref);
  }, [state.saved, nextHref, router]);
  const current = state.saved ?? initial;

  const [provider, setProvider] = useState<SelectableProvider | "">(initial.provider ?? "");
  const [model, setModel] = useState(initial.model ?? "");
  const [apiKey, setApiKey] = useState("");
  const [autoSend, setAutoSend] = useState(initial.autoSend);
  const [threshold, setThreshold] = useState(initial.autoSendThreshold);
  const [routeToTeam, setRouteToTeam] = useState(initial.routeToTeam);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [testing, startTest] = useTransition();

  // After a successful save, clear the typed key so it doesn't linger on screen
  // (React's "adjust state when a prop changes" pattern, no effect needed).
  const [lastSaved, setLastSaved] = useState(state.saved);
  if (state.saved !== lastSaved) {
    setLastSaved(state.saved);
    if (state.saved) setApiKey("");
  }

  const info = provider ? PROVIDER_INFO[provider] : null;
  // The saved key only counts for the provider it was saved with.
  const savedKeyLast4 = provider && provider === current.provider ? current.keyLast4 : null;

  const prices = Object.entries({
    ...Object.fromEntries((info?.models ?? []).map((m) => [m, { input: NaN, output: NaN }])),
    ...current.prices,
  });

  function runTest() {
    setTest(null);
    startTest(async () => setTest(await testAction({ provider, model, apiKey })));
  }

  return (
    <form action={formAction} className="grid gap-5" noValidate>
      {current.mockActive && (
        <FormMessage tone="error">
          AI_PROVIDER=mock is set: the AI returns canned demo answers and ignores these settings. Remove it to use a real provider.
        </FormMessage>
      )}
      {state.error && <FormMessage tone="error">{state.error}</FormMessage>}
      {state.saved && !pending && <FormMessage tone="success">AI settings saved.</FormMessage>}

      <fieldset className={CARD} disabled={pending}>
        <legend className="px-1 text-sm font-medium">Provider</legend>
        <div role="radiogroup" aria-label="AI provider" className="grid gap-2 sm:grid-cols-3">
          {([...SELECTABLE_PROVIDERS, ""] as const).map((id) => (
            <label
              key={id || "none"}
              className={cn(
                "press flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 text-sm",
                "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                provider === id ? "border-primary bg-primary/5 font-medium dark:border-ring dark:bg-ring/10" : "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary",
              )}
            >
              <input
                type="radio"
                name="provider"
                value={id}
                checked={provider === id}
                onChange={() => {
                  setProvider(id);
                  setModel(id ? PROVIDER_INFO[id].defaultModel : "");
                  setTest(null);
                }}
                className="accent-[var(--primary)]"
              />
              {id ? PROVIDER_INFO[id].label : "No AI (plain helpdesk)"}
            </label>
          ))}
        </div>

        {info && (
          <>
            <Field
              label="API key"
              htmlFor="apiKey"
              error={state.issues.apiKey}
              hint={
                savedKeyLast4
                  ? `A key ending in ${savedKeyLast4} is saved, encrypted. Leave this empty to keep it.`
                  : "Stored encrypted. Only the last 4 characters are ever shown."
              }
            >
              <div className="relative">
                <KeyRound aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="apiKey"
                  name="apiKey"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={savedKeyLast4 ? `Saved key ...${savedKeyLast4}` : info.keyHint}
                  className="pl-9 font-mono"
                />
              </div>
            </Field>
            {savedKeyLast4 && (
              <label className="-mt-1 flex min-h-11 items-center gap-2 text-[0.82rem] text-muted-foreground sm:min-h-0">
                <input type="checkbox" name="removeKey" className="accent-[var(--destructive)]" />
                Remove the saved key
              </label>
            )}

            <Field label="Model" htmlFor="model" error={state.issues.model} hint={`Default: ${info.defaultModel}, small and fast. You can type any model id.`}>
              <Input id="model" name="model" list="model-options" value={model} onChange={(e) => setModel(e.target.value)} spellCheck={false} className="font-mono" />
              <datalist id="model-options">
                {info.models.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </Field>

            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" variant="outline" onClick={runTest} disabled={testing || (!apiKey && !savedKeyLast4)} className="press h-11 px-3.5 sm:h-8">
                {testing && <Loader2 aria-hidden className="animate-spin" />}
                {testing ? "Testing..." : "Test connection"}
              </Button>
              <p role="status" aria-live="polite" className="min-w-0 flex-1 text-[0.82rem]">
                {test && (
                  <span className={cn("inline-flex items-start gap-1.5", test.ok ? "text-success" : "text-destructive")}>
                    {test.ok ? <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0" /> : <CircleX aria-hidden className="mt-0.5 size-4 shrink-0" />}
                    <span>{test.message}</span>
                  </span>
                )}
              </p>
            </div>
          </>
        )}
      </fieldset>

      <fieldset className={CARD} disabled={pending}>
        <legend className="px-1 text-sm font-medium">Automatic replies</legend>
        <SwitchRow name="autoSend" checked={autoSend} onChange={setAutoSend} label="Let the AI send answers by itself">
          Off: the AI only writes drafts for an agent to send. On: it replies when the answer comes from a published
          article, cites it, and is at least as confident as the threshold below.
        </SwitchRow>

        <div className={cn("grid gap-2", !autoSend && "opacity-60")}>
          <div className="flex items-center justify-between">
            <label htmlFor="autoSendThreshold" className="text-[0.82rem] font-medium">
              Confidence threshold
            </label>
            <output htmlFor="autoSendThreshold" className="font-mono text-[0.82rem] tabular-nums">
              {Math.round(threshold * 100)}%
            </output>
          </div>
          <input
            id="autoSendThreshold"
            name="autoSendThreshold"
            type="range"
            min={0.5}
            max={1}
            step={0.05}
            value={threshold}
            onChange={(e) => setThreshold(Number(e.target.value))}
            className="h-11 w-full accent-[var(--primary)] sm:h-6"
          />
          <p className="text-[0.78rem] text-muted-foreground">Higher means fewer automatic replies and more drafts. 80% is a good start.</p>
        </div>
      </fieldset>

      <fieldset className={CARD} disabled={pending}>
        <legend className="px-1 text-sm font-medium">Department routing</legend>
        <SwitchRow name="routeToTeam" checked={routeToTeam} onChange={setRouteToTeam} label="AI may route tickets to a department">
          New tickets land in the default department. On: the AI may move a ticket from there to the department whose
          work it is. It only picks from active departments, never creates them or changes who is in them, and leaves
          tickets a person or workflow already moved.
        </SwitchRow>
      </fieldset>

      {suggestions && <SuggestionFields initial={state.savedSuggestions ?? suggestions} disabled={pending} />}

      <fieldset className={CARD} disabled={pending}>
        <legend className="px-1 text-sm font-medium">Prices for cost reports</legend>
        <p className="-mt-1 text-[0.8rem] leading-snug text-muted-foreground">
          US dollars per million tokens, from your provider&apos;s pricing page. Reports multiply them by the tokens each
          ticket used. Leave a model blank to show tokens only.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[26rem] text-[0.82rem]">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th scope="col" className="pb-2 font-medium">Model</th>
                <th scope="col" className="w-32 pb-2 font-medium">Input $ / 1M</th>
                <th scope="col" className="w-32 pb-2 font-medium">Output $ / 1M</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {prices.map(([modelId, price], i) => (
                <tr key={modelId}>
                  <td className="py-1.5 pr-3 font-mono">
                    <input type="hidden" name={`price_model_${i}`} value={modelId} />
                    {modelId}
                  </td>
                  <td className="py-1.5 pr-2">
                    <Input
                      aria-label={`${modelId} input price`}
                      name={`price_in_${i}`}
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="0.01"
                      defaultValue={Number.isNaN(price.input) ? "" : price.input}
                      className="font-mono tabular-nums"
                    />
                  </td>
                  <td className="py-1.5">
                    <Input
                      aria-label={`${modelId} output price`}
                      name={`price_out_${i}`}
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="0.01"
                      defaultValue={Number.isNaN(price.output) ? "" : price.output}
                      className="font-mono tabular-nums"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </fieldset>

      <div className="flex justify-end">
        <Button type="submit" disabled={pending} className="press h-11 w-full px-4 sm:h-9 sm:w-auto">
          {pending ? "Saving..." : submitLabel}
        </Button>
      </div>
    </form>
  );
}

/**
 * Merge and split suggestions (v1.3). The AI only suggests; an agent
 * reviews and approves every merge or split.
 */
function SuggestionFields({ initial, disabled }: { initial: SuggestionSettingsView; disabled: boolean }) {
  const [duplicates, setDuplicates] = useState(initial.suggestDuplicates);
  const [splits, setSplits] = useState(initial.suggestSplits);
  const [threshold, setThreshold] = useState(initial.mergeThreshold);
  return (
    <fieldset className={CARD} disabled={disabled}>
      <legend className="px-1 text-sm font-medium">Suggestions</legend>
      <input type="hidden" name="suggestionsShown" value="1" />
      <SwitchRow name="suggestDuplicates" checked={duplicates} onChange={setDuplicates} label="Suggest likely duplicates">
        After triage, the AI compares a new ticket with open tickets from the same person (last 14 days) or the same
        organization (last 3 days) in the same department, and suggests a merge or a link. Agents review every one.
      </SwitchRow>

      <div className={cn("grid gap-2", !duplicates && "opacity-60")}>
        <div className="flex items-center justify-between">
          <label htmlFor="mergeThreshold" className="text-[0.82rem] font-medium">
            Merge threshold
          </label>
          <output htmlFor="mergeThreshold" className="font-mono text-[0.82rem] tabular-nums">
            {Math.round(threshold * 100)}%
          </output>
        </div>
        <input
          id="mergeThreshold"
          name="mergeThreshold"
          type="range"
          min={0.5}
          max={1}
          step={0.05}
          value={threshold}
          onChange={(e) => setThreshold(Number(e.target.value))}
          className="h-11 w-full accent-[var(--primary)] sm:h-6"
        />
        <p className="text-[0.78rem] text-muted-foreground">
          A duplicate at least this sure is offered as a merge, and the AI drafts instead of auto-sending on it. Below it,
          you get a &ldquo;related&rdquo; link suggestion. 75% is a good start.
        </p>
      </div>

      <SwitchRow name="suggestSplits" checked={splits} onChange={setSplits} label="Suggest splitting emails with several requests">
        When one email asks for unrelated things, the AI lists them so an agent can open each as its own ticket, quoting
        the requester&apos;s own words.
      </SwitchRow>
    </fieldset>
  );
}

/** An on/off switch with a label and an explanation (a real checkbox, so the form posts "on"). */
function SwitchRow({
  name,
  checked,
  onChange,
  label,
  children,
}: {
  name: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3">
      <input type="checkbox" name={name} checked={checked} onChange={(e) => onChange(e.target.checked)} className="peer sr-only" role="switch" aria-checked={checked} />
      <span
        aria-hidden
        className={cn(
          "relative mt-0.5 h-5 w-9 shrink-0 rounded-full bg-input transition-colors duration-150",
          "peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-card",
          "after:absolute after:top-0.5 after:left-0.5 after:size-4 after:rounded-full after:bg-card after:shadow-sm after:transition-transform after:duration-200 after:ease-[var(--ease-out)]",
          checked && "bg-success after:translate-x-4",
        )}
      />
      <span className="grid gap-0.5">
        <span className="text-sm font-medium">{label}</span>
        <span className="text-[0.8rem] leading-snug text-muted-foreground">{children}</span>
      </span>
    </label>
  );
}
