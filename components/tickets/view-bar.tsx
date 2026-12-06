"use client";

// The line above the filter bar that turns filters into a saved view.
//
// - Filtering with no view open: "Save view".
// - On a saved view whose filters were changed: "Modified", with "Update
//   view" (if you may edit it), "Save as new" and "Reset".
//
// "Save view" asks for a name and who sees it. "Everyone" is offered to
// admins only; agents keep private views (the service checks this too).

import { Bookmark, RotateCcw, Users } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import { saveViewAction, updateViewAction } from "@/app/(app)/tickets/view-actions";
import { Input, Label } from "@/components/shell/form-controls";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { ViewSort } from "@/lib/services/views";
import { canonical } from "./filter-state";
import type { Conditions } from "@/lib/workflows/conditions";
import { cn } from "@/lib/utils";

export type BarView = { id: string; name: string; shared: boolean; canEdit: boolean; sort: ViewSort };

const BUTTON =
  "press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-[0.82rem] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 sm:h-8";

export function ViewBar({
  view,
  modified,
  filtered,
  conditions,
  canShare,
}: {
  /** The saved view the list started from, if any. */
  view: BarView | null;
  /** True when the filters differ from that view's. */
  modified: boolean;
  /** True when any filter is set. */
  filtered: boolean;
  conditions: Conditions;
  /** Admins may share views with everyone. */
  canShare: boolean;
}) {
  const router = useRouter();
  const ids = useId();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [issue, setIssue] = useState("");
  // The last save's result. `lands` is where the list goes next (the view and
  // its filters): arriving there keeps the message, any other change clears it.
  const [status, setStatus] = useState<{ ok: boolean; text: string; lands?: string } | null>(null);
  const [fading, setFading] = useState(false);
  const [pending, start] = useTransition();

  const here = `${view?.id ?? ""}|${canonical(conditions)}`;
  const [seen, setSeen] = useState(here);
  if (here !== seen) {
    setSeen(here);
    if (status && status.lands !== here) {
      setStatus(null);
      setFading(false);
    }
  }

  // A success message is read out, then fades after about 4 seconds. Errors stay until the next change.
  useEffect(() => {
    if (!status?.ok) return;
    const fade = setTimeout(() => setFading(true), 4000);
    const clear = setTimeout(() => {
      setStatus(null);
      setFading(false);
    }, 4300);
    return () => {
      clearTimeout(fade);
      clearTimeout(clear);
    };
  }, [status]);

  const showSave = view ? modified : filtered;
  const statusLine = (
    <p
      role="status"
      aria-live="polite"
      className={cn(
        "text-[0.78rem] transition-opacity duration-300 ease-out motion-reduce:transition-none",
        status?.ok === false ? "text-destructive" : "text-muted-foreground",
        fading && "opacity-0",
      )}
    >
      {pending ? "Saving…" : status?.text}
    </p>
  );
  // Nothing to offer: only the status line, taking no room, so the list
  // doesn't jump when the message goes.
  if (!showSave) return <div className="relative h-0 [&>p]:absolute [&>p]:-top-2.5 [&>p]:left-0 [&>p]:leading-5">{statusLine}</div>;

  const openDialog = () => {
    setName(view ? `${view.name} (copy)` : "");
    setShared(false);
    setIssue("");
    setDialogOpen(true);
  };

  const save = () =>
    start(async () => {
      const result = await saveViewAction({ name, conditions, shared, sort: view?.sort });
      if (!result.ok) {
        setIssue(result.issues.name ?? result.message);
        return;
      }
      setDialogOpen(false);
      setFading(false);
      setStatus({ ok: true, text: result.message, lands: `${result.viewId}|${canonical(conditions)}` });
      router.push(`/tickets?view=${result.viewId}`);
    });

  const update = () =>
    start(async () => {
      if (!view) return;
      const result = await updateViewAction({ id: view.id, conditions });
      setFading(false);
      setStatus({ ok: result.ok, text: result.message, lands: result.ok ? `${view.id}|${canonical(conditions)}` : undefined });
      if (result.ok) router.push(`/tickets?view=${view.id}`);
    });

  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1">
      {showSave && view && (
        <span className="inline-flex h-6 items-center rounded-md bg-warning-soft px-2 text-[0.75rem] font-medium text-warning">
          Modified
        </span>
      )}
      {showSave && view?.canEdit && (
        <button type="button" onClick={update} disabled={pending} className={cn(BUTTON, "bg-primary text-primary-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85")}>
          Update view
        </button>
      )}
      {showSave && (
        <button
          type="button"
          onClick={openDialog}
          disabled={pending}
          className={cn(
            BUTTON,
            view?.canEdit
              ? "border bg-card [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary"
              : "bg-primary text-primary-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85",
          )}
        >
          <Bookmark aria-hidden className="size-3.5" />
          {view ? "Save as new view" : "Save view"}
        </button>
      )}
      {showSave && view && (
        <Link
          href={`/tickets?view=${view.id}`}
          className={cn(BUTTON, "text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground")}
        >
          <RotateCcw aria-hidden className="size-3.5" />
          Reset filters
        </Link>
      )}
      {statusLine}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="p-5 sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg">Save view</DialogTitle>
            <DialogDescription>It keeps these filters, and shows up under Tickets with a live count.</DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor={`${ids}-name`}>Name</Label>
              <Input
                id={`${ids}-name`}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setIssue("");
                }}
                maxLength={120}
                placeholder="e.g. My old tickets"
                aria-invalid={Boolean(issue)}
                aria-describedby={issue ? `${ids}-issue` : undefined}
                autoFocus
              />
              {issue && (
                <p id={`${ids}-issue`} className="text-[0.8rem] text-destructive">
                  {issue}
                </p>
              )}
            </div>

            {canShare && (
              <fieldset className="grid gap-1.5">
                <legend className="mb-1.5 text-[0.82rem]">Who sees it</legend>
                <div className="grid grid-cols-2 gap-1 rounded-lg bg-secondary p-0.5">
                  {[
                    { value: false, label: "Only me" },
                    { value: true, label: "Everyone" },
                  ].map((choice) => (
                    <label
                      key={choice.label}
                      className={cn(
                        "press flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-md text-[0.85rem] font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring sm:h-9",
                        shared === choice.value ? "bg-card text-foreground shadow-xs" : "text-muted-foreground",
                      )}
                    >
                      <input type="radio" name="visibility" className="sr-only" checked={shared === choice.value} onChange={() => setShared(choice.value)} />
                      {choice.value && <Users aria-hidden className="size-3.5" />}
                      {choice.label}
                    </label>
                  ))}
                </div>
                <p className="text-[0.78rem] text-muted-foreground">
                  {shared ? "Every agent sees it with their own count. \"Me\" means whoever is looking." : "Only you see it."}
                </p>
              </fieldset>
            )}

            <div className="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:justify-end">
              <button type="button" onClick={() => setDialogOpen(false)} className={cn(BUTTON, "border bg-card px-3.5 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary")}>
                Cancel
              </button>
              <button
                type="submit"
                disabled={pending || !name.trim()}
                className={cn(BUTTON, "bg-primary px-3.5 text-primary-foreground sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85")}
              >
                {pending ? "Saving…" : "Save view"}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
