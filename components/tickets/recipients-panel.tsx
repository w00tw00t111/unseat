"use client";

// The ticket's Recipients panel: who gets the public replies. The requester
// always does, and so does anyone they CC'd on their latest email. People
// listed here get every reply too: someone an agent added, or the requester
// of a ticket merged into this one. Internal notes never go to anyone.

import { Plus, X } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { addRecipientAction, removeRecipientAction } from "@/app/(app)/tickets/[number]/link-actions";
import { Input, Label } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import type { RecipientDto } from "@/lib/services/recipients";
import { cn } from "@/lib/utils";

const QUIET =
  "press inline-flex min-h-11 items-center gap-1 rounded-md px-1.5 text-[0.8rem] outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8";

// Long addresses are cut with an ellipsis; the full text is in the tooltip.
function Person({ name, address, note }: { name: string | null; address: string; note?: string }) {
  return (
    <span className="grid min-w-0 flex-1 grid-cols-1" title={name ? `${name} <${address}>` : address}>
      <span className="truncate text-[0.84rem]">{name || address}</span>
      <span className="truncate text-[0.75rem] text-muted-foreground empty:hidden">
        {name ? address : null}
        {name && note ? " · " : null}
        {note}
      </span>
    </span>
  );
}

export function RecipientsPanel({
  number,
  requester,
  recipients,
  canChange,
}: {
  number: number;
  requester: { name: string; email: string };
  recipients: RecipientDto[];
  canChange: boolean;
}) {
  const id = useId();
  const [adding, setAdding] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const run = (action: () => ReturnType<typeof addRecipientAction>, onDone?: () => void) =>
    start(async () => {
      const result = await action();
      setStatus({ ok: result.ok, text: result.message });
      if (result.ok) onDone?.();
    });

  return (
    <section aria-labelledby={id} className="min-w-0 rounded-xl border bg-card px-4 py-4">
      <h2 id={id} className="mb-3 text-[0.72rem] font-medium tracking-wide text-muted-foreground uppercase">
        Recipients
      </h2>

      <ul aria-label="Who gets public replies" className="grid grid-cols-1 gap-1">
        <li className="flex min-h-9 items-center gap-2">
          <Person name={requester.name} address={requester.email} />
          <span className="shrink-0 text-[0.72rem] text-muted-foreground">Requester</span>
        </li>
        {recipients.map((r) => (
          <li key={r.address} className="flex min-h-9 items-center gap-2">
            <Person name={r.name} address={r.address} note={r.reason === "merge" ? "from a merged ticket" : undefined} />
            {canChange && (
              <button
                type="button"
                disabled={pending}
                onClick={() => run(() => removeRecipientAction(number, r.address))}
                aria-label={`Stop sending replies to ${r.name || r.address}`}
                className={cn(
                  QUIET,
                  "min-w-11 shrink-0 justify-center text-muted-foreground sm:min-w-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
                )}
              >
                <X aria-hidden className="size-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>

      {canChange &&
        (adding ? (
          <form
            className="mt-3 grid grid-cols-1 gap-2"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              const address = String(form.get("address") ?? "");
              const name = String(form.get("name") ?? "");
              run(() => addRecipientAction(number, address, name), () => setAdding(false));
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-address`}>Email</Label>
              <Input id={`${id}-address`} name="address" type="email" autoComplete="off" required autoFocus disabled={pending} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-name`}>
                Name <span className="text-muted-foreground">(optional)</span>
              </Label>
              <Input id={`${id}-name`} name="name" autoComplete="off" disabled={pending} />
            </div>
            <p className="text-[0.75rem] text-muted-foreground">They&apos;ll be copied on every public reply from now on.</p>
            <div className="flex gap-2">
              <Button type="submit" className="h-11 flex-1 sm:h-8" disabled={pending}>
                Add recipient
              </Button>
              <Button type="button" variant="outline" className="h-11 sm:h-8" onClick={() => setAdding(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => {
              setAdding(true);
              setStatus(null);
            }}
            className={cn(QUIET, "mt-2 -ml-1.5 font-medium text-link [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary")}
          >
            <Plus aria-hidden className="size-3.5" />
            Add recipient
          </button>
        ))}

      {status && (
        <p role={status.ok ? "status" : "alert"} className={cn("mt-2 text-[0.78rem]", status.ok ? "text-muted-foreground" : "text-destructive")}>
          {status.text}
        </p>
      )}
    </section>
  );
}
