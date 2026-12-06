"use client";

// HR intake links on /settings/runbooks: no-login links to the request form
// (/intake/...), one per HR team or client. Only a hash of each link is
// stored, so the link is shown once, right after it's made; a lost link is
// revoked and replaced.

import { Check, Copy, Link2, Plus } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { createIntakeLinkAction, revokeIntakeLinkAction } from "@/app/(app)/settings/runbooks/actions";
import { FormMessage, Input, Label, Select } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { IntakeLinkDto } from "@/lib/services/runbook-intake";
import type { TemplateSummaryDto } from "@/lib/services/runbook-templates";
import { cn } from "@/lib/utils";
import { SMALL_BUTTON } from "./template-list";

type Kind = "onboarding" | "offboarding";
const KINDS: Kind[] = ["onboarding", "offboarding"];
const KIND_LABEL: Record<Kind, string> = { onboarding: "Onboarding", offboarding: "Offboarding" };

function whenUsed(iso: string | null): string {
  if (!iso) return "Never used";
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days < 1) return "Used today";
  if (days === 1) return "Used yesterday";
  if (days < 30) return `Used ${days} days ago`;
  return `Last used ${new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
}

export function IntakeLinks({ links, templates }: { links: IntakeLinkDto[]; templates: TemplateSummaryDto[] }) {
  const [dialog, setDialog] = useState({ key: 0, open: false });
  const [confirming, setConfirming] = useState<string | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const live = links.filter((l) => !l.revoked);
  const revoked = links.filter((l) => l.revoked);
  const templateName = new Map(templates.map((t) => [t.id, t.name]));

  return (
    <section aria-labelledby="intake-heading">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-xl">
          <h2 id="intake-heading" className="text-lg">
            HR intake links
          </h2>
          <p className="mt-1 text-[0.88rem] text-muted-foreground">
            A link HR (or a client&apos;s HR) uses to tell you about a joiner or leaver, without an account. Each request waits for an agent
            to review and start it.
          </p>
        </div>
        <button type="button" className={SMALL_BUTTON} onClick={() => setDialog((d) => ({ key: d.key + 1, open: true }))}>
          <Plus aria-hidden className="size-3.5" />
          New link
        </button>
      </div>

      {status && (
        <div className="mb-3">
          <FormMessage tone={status.ok ? "success" : "error"}>{status.text}</FormMessage>
        </div>
      )}

      {live.length === 0 ? (
        <p className="rounded-xl border border-dashed px-4 py-5 text-[0.85rem] text-muted-foreground">
          No links yet. Make one for each HR team or client, so you can revoke one without affecting the others.
        </p>
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {live.map((link) => (
            <li key={link.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <Link2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[0.9rem] font-medium">{link.name}</p>
                <p className="mt-0.5 text-[0.78rem] text-muted-foreground">
                  {link.kinds.map((k) => KIND_LABEL[k]).join(" and ")}
                  {Object.values(link.defaultTemplateIds).some(Boolean) &&
                    ` · suggests ${KINDS.map((k) => link.defaultTemplateIds[k] && templateName.get(link.defaultTemplateIds[k]!))
                      .filter(Boolean)
                      .join(", ")}`}
                </p>
              </div>
              <span className="text-[0.78rem] text-muted-foreground">{whenUsed(link.lastUsedAt)}</span>
              {confirming === link.id ? (
                <span className="flex flex-wrap items-center gap-2 text-[0.82rem]">
                  Revoke? It stops working at once.
                  <Button
                    type="button"
                    variant="destructive"
                    className="press h-11 sm:h-8"
                    disabled={pending}
                    onClick={() =>
                      start(async () => {
                        const r = await revokeIntakeLinkAction(link.id);
                        setStatus({ ok: r.ok, text: r.message });
                        setConfirming(null);
                      })
                    }
                  >
                    Revoke link
                  </Button>
                  <Button type="button" variant="ghost" className="press h-11 sm:h-8" onClick={() => setConfirming(null)}>
                    Keep it
                  </Button>
                </span>
              ) : (
                <button type="button" className={cn(SMALL_BUTTON, "text-destructive")} onClick={() => setConfirming(link.id)}>
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {revoked.length > 0 && (
        <p className="mt-2 text-[0.78rem] text-muted-foreground">
          Revoked: {revoked.map((l) => l.name).join(", ")}
        </p>
      )}

      <NewLinkDialog
        key={dialog.key}
        open={dialog.open}
        onOpenChange={(open) => setDialog((d) => ({ ...d, open }))}
        templates={templates}
        onMade={(text) => setStatus({ ok: true, text })}
      />
    </section>
  );
}

function NewLinkDialog({
  open,
  onOpenChange,
  templates,
  onMade,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: TemplateSummaryDto[];
  onMade: (message: string) => void;
}) {
  const ids = useId();
  const [name, setName] = useState("");
  const [kinds, setKinds] = useState<Kind[]>([...KINDS]);
  const [suggest, setSuggest] = useState<Partial<Record<Kind, string>>>({});
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();

  const toggle = (k: Kind) => setKinds((ks) => (ks.includes(k) ? ks.filter((x) => x !== k) : KINDS.filter((x) => x === k || ks.includes(x))));

  const make = () =>
    start(async () => {
      const defaultTemplateIds = Object.fromEntries(Object.entries(suggest).filter(([k, v]) => v && kinds.includes(k as Kind)));
      const r = await createIntakeLinkAction({ name, kinds, defaultTemplateIds });
      if (r.ok) {
        // This page's own origin: the address admins (and so HR) actually use.
        setUrl(window.location.origin + r.data.path);
        onMade(r.message);
      } else {
        setIssues(r.issues);
        setError(Object.keys(r.issues).length ? null : r.message);
      }
    });

  const copy = async () => {
    if (!url) return;
    await navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="p-5 sm:max-w-md">
        {url ? (
          <>
            <DialogHeader>
              <DialogTitle className="text-lg">Copy the link now</DialogTitle>
              <DialogDescription>This is the only time it&apos;s shown. If it&apos;s lost, revoke it and make a new one.</DialogDescription>
            </DialogHeader>
            <div className="grid gap-3">
              <div className="flex gap-2">
                <Input readOnly value={url} aria-label="Intake link" className="font-mono text-[0.78rem]" onFocus={(e) => e.currentTarget.select()} />
                <Button type="button" className="press h-11 shrink-0 sm:h-9" onClick={copy}>
                  {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
              <p className="text-[0.8rem] text-muted-foreground" aria-live="polite">
                Anyone with the link can send a request, so share it only with HR.
              </p>
              <div className="flex justify-end">
                <Button type="button" variant="outline" className="press h-11 sm:h-9" onClick={() => onOpenChange(false)}>
                  Done
                </Button>
              </div>
            </div>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="text-lg">New HR intake link</DialogTitle>
              <DialogDescription>Make one per HR team or client, so each can be revoked on its own.</DialogDescription>
            </DialogHeader>
            <form
              className="grid gap-4"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                make();
              }}
            >
              {error && <FormMessage tone="error">{error}</FormMessage>}
              <div className="grid gap-1.5">
                <Label htmlFor={`${ids}-name`}>Name</Label>
                <Input
                  id={`${ids}-name`}
                  value={name}
                  maxLength={120}
                  autoComplete="off"
                  autoFocus
                  placeholder="Acme Robotics HR"
                  onChange={(e) => setName(e.target.value)}
                  aria-invalid={!!issues.name || undefined}
                />
                {issues.name && <p className="text-[0.8rem] text-destructive">{issues.name}</p>}
              </div>
              <fieldset className="grid gap-2">
                <legend className="mb-1.5 text-[0.82rem]">Requests it takes</legend>
                {KINDS.map((k) => {
                  const options = templates.filter((t) => t.kind === k);
                  return (
                    <div key={k} className="grid gap-2 rounded-lg border p-3">
                      <label className="flex min-h-8 cursor-pointer items-center gap-2.5 text-[0.88rem]">
                        <input type="checkbox" checked={kinds.includes(k)} onChange={() => toggle(k)} className="size-4 accent-foreground" />
                        {KIND_LABEL[k]}
                      </label>
                      {kinds.includes(k) && options.length > 0 && (
                        <div className="grid gap-1">
                          <Label htmlFor={`${ids}-${k}`} className="text-[0.78rem] text-muted-foreground">
                            Template to suggest
                          </Label>
                          <Select id={`${ids}-${k}`} value={suggest[k] ?? ""} onChange={(e) => setSuggest((s) => ({ ...s, [k]: e.target.value || undefined }))}>
                            <option value="">None: the agent picks</option>
                            {options.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                              </option>
                            ))}
                          </Select>
                          {issues[`defaultTemplateIds.${k}`] && <p className="text-[0.8rem] text-destructive">{issues[`defaultTemplateIds.${k}`]}</p>}
                        </div>
                      )}
                    </div>
                  );
                })}
                {issues.kinds && <p className="text-[0.8rem] text-destructive">{issues.kinds}</p>}
              </fieldset>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" className="press h-11 sm:h-9" onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                <Button type="submit" className="press h-11 sm:h-9" disabled={pending}>
                  {pending ? "Making…" : "Make link"}
                </Button>
              </div>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
