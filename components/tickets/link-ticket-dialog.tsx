"use client";

// "Link to a ticket": connect this ticket to another by number, as related
// or as a duplicate. A duplicate link is the light alternative to merging:
// both tickets stay open and keep their own conversations. Opened from the
// header's More menu and from the Links panel.

import { useId, useState, useTransition } from "react";
import { addLinkAction } from "@/app/(app)/tickets/[number]/link-actions";
import { Field, FormMessage, Input } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

type LinkKind = "related" | "duplicate_of";

const KINDS: { value: LinkKind; label: string; hint: string }[] = [
  { value: "related", label: "Related", hint: "About the same thing, worked separately." },
  { value: "duplicate_of", label: "Duplicate of", hint: "The same request. Both stay open; merge to combine them." },
];

export function LinkTicketDialog({
  number,
  open,
  onOpenChange,
  onLinked,
}: {
  number: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLinked?: (message: string) => void;
}) {
  const ids = useId();
  const [other, setOther] = useState("");
  const [kind, setKind] = useState<LinkKind>("related");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setOther("");
      setKind("related");
      setError(null);
    }
  };

  const submit = () => {
    // People type "#123" as often as "123".
    const otherNumber = Number(other.trim().replace(/^#/, ""));
    if (!Number.isSafeInteger(otherNumber) || otherNumber <= 0) {
      setError("Enter a ticket number, like 123");
      return;
    }
    start(async () => {
      const result = await addLinkAction(number, otherNumber, kind);
      if (result.ok) {
        onLinked?.(result.message);
        close(false);
      } else {
        setError(result.message);
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="p-5 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-lg">Link #{number} to a ticket</DialogTitle>
          <DialogDescription>The link shows on both tickets, with each one&apos;s status.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Field label="Ticket number" htmlFor={`${ids}-other`}>
            <Input
              id={`${ids}-other`}
              inputMode="numeric"
              autoComplete="off"
              placeholder="123"
              value={other}
              onChange={(e) => setOther(e.target.value)}
              autoFocus
              className="font-mono"
            />
          </Field>

          <fieldset className="grid gap-2">
            <legend className="mb-1.5 text-[0.82rem]">How they relate</legend>
            {KINDS.map((k) => (
              <label
                key={k.value}
                className={cn(
                  "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors",
                  kind === k.value ? "border-ring bg-secondary/60" : "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary/40",
                )}
              >
                <input
                  type="radio"
                  name={`${ids}-kind`}
                  value={k.value}
                  checked={kind === k.value}
                  onChange={() => setKind(k.value)}
                  className="mt-0.5 size-4 accent-primary"
                />
                <span className="grid gap-0.5">
                  <span className="text-[0.85rem] font-medium">{k.label}</span>
                  <span className="text-[0.78rem] leading-snug text-muted-foreground">{k.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>

          {error && <FormMessage tone="error">{error}</FormMessage>}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" className="h-11 sm:h-8" onClick={() => close(false)}>
              Cancel
            </Button>
            <Button type="submit" className="h-11 sm:h-8" disabled={pending}>
              {pending ? "Linking…" : "Link ticket"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
