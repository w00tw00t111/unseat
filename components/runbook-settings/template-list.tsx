"use client";

// The templates on /settings/runbooks, onboarding first, then offboarding,
// archived ones folded away at the bottom. Each opens in the editor.

import { ChevronRight, Lock, Plus, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { restoreTemplateAction } from "@/app/(app)/settings/runbooks/actions";
import { FormMessage } from "@/components/shell/form-controls";
import type { TemplateSummaryDto } from "@/lib/services/runbook-templates";
import { cn } from "@/lib/utils";

const KIND_LABEL = { onboarding: "Onboarding", offboarding: "Offboarding" } as const;
const HOVER = "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary";
export const SMALL_BUTTON = cn(
  "press inline-flex h-11 items-center gap-1.5 rounded-lg border bg-card px-3 text-[0.82rem] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 sm:h-8",
  HOVER,
);

export function TemplateList({ templates }: { templates: TemplateSummaryDto[] }) {
  const active = templates.filter((t) => !t.archived);
  const archived = templates.filter((t) => t.archived);
  const [showArchived, setShowArchived] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  return (
    <section aria-labelledby="templates-heading">
      <div className="mb-4 max-w-xl">
        <h2 id="templates-heading" className="text-lg">
          Runbook templates
        </h2>
        <p className="mt-1 text-[0.88rem] text-muted-foreground">
          The steps of an onboarding or offboarding: who does each one, and when, counted in business days from the start date or last
          day. Editing a template saves a new version; runbooks already running keep theirs.
        </p>
      </div>

      {status && (
        <div className="mb-3">
          <FormMessage tone={status.ok ? "success" : "error"}>{status.text}</FormMessage>
        </div>
      )}

      <div className="grid gap-6">
        {(["onboarding", "offboarding"] as const).map((kind) => {
          const rows = active.filter((t) => t.kind === kind);
          return (
            <div key={kind}>
              <div className="mb-2 flex items-center justify-between gap-3">
                <h3 className="text-[0.82rem] font-medium text-muted-foreground">{KIND_LABEL[kind]}</h3>
                <Link href={`/settings/runbooks/new?kind=${kind}`} className={SMALL_BUTTON}>
                  <Plus aria-hidden className="size-3.5" />
                  New {kind} template
                </Link>
              </div>
              {rows.length === 0 ? (
                <p className="rounded-xl border border-dashed px-4 py-5 text-[0.85rem] text-muted-foreground">
                  No {kind} templates. Agents can&apos;t start an {kind} until there is one.
                </p>
              ) : (
                <ul className="divide-y overflow-hidden rounded-xl border bg-card">
                  {rows.map((t) => (
                    <li key={t.id}>
                      <Link
                        href={`/settings/runbooks/${t.id}`}
                        className={cn("group flex items-center gap-3 px-4 py-3 outline-none focus-visible:bg-secondary", HOVER)}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2 text-[0.9rem] font-medium">
                            <span className="truncate">{t.name}</span>
                            {t.confidentialDefault && (
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-secondary px-1.5 py-0.5 text-[0.7rem] font-normal text-muted-foreground">
                                <Lock aria-hidden className="size-3" />
                                Confidential
                              </span>
                            )}
                          </span>
                          {t.description && <span className="mt-0.5 block truncate text-[0.8rem] text-muted-foreground">{t.description}</span>}
                        </span>
                        <span className="hidden shrink-0 text-[0.78rem] text-muted-foreground tabular-nums sm:block">
                          {t.taskCount} {t.taskCount === 1 ? "step" : "steps"} · v{t.version}
                        </span>
                        <ChevronRight
                          aria-hidden
                          className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-out group-hover:translate-x-0.5"
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}

        {archived.length > 0 && (
          <div>
            <button
              type="button"
              className="press inline-flex min-h-11 items-center gap-1.5 text-[0.82rem] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8"
              aria-expanded={showArchived}
              onClick={() => setShowArchived((s) => !s)}
            >
              <ChevronRight aria-hidden className={cn("size-3.5 transition-transform duration-150 ease-out", showArchived && "rotate-90")} />
              Archived ({archived.length})
            </button>
            {showArchived && (
              <ul className="enter mt-2 divide-y rounded-xl border">
                {archived.map((t) => (
                  <li key={t.id} className="flex items-center gap-3 px-4 py-2.5">
                    <Link href={`/settings/runbooks/${t.id}`} className="min-w-0 flex-1 truncate text-[0.85rem] text-muted-foreground hover:text-foreground">
                      {t.name} <span className="text-[0.78rem]">· {KIND_LABEL[t.kind]}</span>
                    </Link>
                    <button
                      type="button"
                      disabled={pending}
                      className={SMALL_BUTTON}
                      onClick={() =>
                        start(async () => {
                          const r = await restoreTemplateAction(t.id);
                          setStatus({ ok: r.ok, text: r.message });
                        })
                      }
                    >
                      <RotateCcw aria-hidden className="size-3.5" />
                      Restore
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
