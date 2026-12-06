"use client";

// Change date and Cancel runbook, at the top of the Runbook panel.
// Changing the date moves every open task's due date with it; finished tasks
// keep theirs. Cancelling closes every open task, so it asks first.

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Dialog } from "@base-ui/react/dialog";
import { useState, useTransition } from "react";
import { cancelRunbookAction, changeRunbookDateAction } from "@/app/(app)/runbooks/actions";
import { Field, Input } from "@/components/shell/form-controls";
import { cn } from "@/lib/utils";

const BUTTON =
  "press inline-flex h-11 items-center justify-center rounded-lg px-3.5 text-[0.85rem] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 sm:h-9";
const SECONDARY = cn(BUTTON, "border bg-card [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary");
const PRIMARY = cn(BUTTON, "bg-primary text-primary-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85");
const DANGER = cn(BUTTON, "bg-destructive text-white [@media(hover:hover)_and_(pointer:fine)]:hover:bg-destructive/85");
const BACKDROP =
  "fixed inset-0 isolate z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0";
const POPUP =
  "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-3 rounded-xl bg-popover p-5 text-sm text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95";

/** "15:00" for an instant, in the runbook's zone. */
function timeIn(iso: string, timeZone?: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone });
}

export function RunbookActions({
  number,
  kind,
  state,
  anchorDate,
  cutoffAt,
  timeZone,
}: {
  number: number;
  kind: "onboarding" | "offboarding";
  state: "requested" | "active";
  anchorDate: string;
  cutoffAt: string | null;
  timeZone?: string;
}) {
  const [dateOpen, setDateOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [pending, start] = useTransition();
  const anchorLabel = kind === "onboarding" ? "Start date" : "Last day";

  const changeDate = (form: FormData) => {
    setError(null);
    start(async () => {
      const result = await changeRunbookDateAction({
        number,
        anchorDate: String(form.get("anchorDate") ?? ""),
        ...(kind === "offboarding" ? { cutoffTime: String(form.get("cutoffTime") ?? "") } : {}),
      });
      if (!result.ok) return setError(result.message);
      setDateOpen(false);
      setStatus(result.message);
    });
  };

  const cancel = (form: FormData) => {
    setError(null);
    start(async () => {
      const result = await cancelRunbookAction({ number, reason: String(form.get("reason") ?? "") });
      if (!result.ok) return setError(result.message);
      setCancelOpen(false);
      setStatus(result.message);
    });
  };

  return (
    <div className="flex flex-col gap-2 sm:items-end">
      <div className="flex gap-2">
        {state === "active" && (
          <Dialog.Root open={dateOpen} onOpenChange={(open) => (setDateOpen(open), setError(null))}>
            <Dialog.Trigger className={SECONDARY}>Change {anchorLabel.toLowerCase()}</Dialog.Trigger>
            <Dialog.Portal>
              <Dialog.Backdrop className={BACKDROP} />
              <Dialog.Popup className={POPUP}>
                <Dialog.Title className="text-base font-medium">Change the {anchorLabel.toLowerCase()}</Dialog.Title>
                <Dialog.Description className="text-[0.85rem] text-muted-foreground">
                  Every open task moves with it, counted in business days. Finished tasks keep their dates.
                </Dialog.Description>
                <form action={changeDate} className="grid gap-3">
                  <Field label={anchorLabel} htmlFor="runbook-anchor">
                    <Input id="runbook-anchor" name="anchorDate" type="date" required defaultValue={anchorDate} />
                  </Field>
                  {kind === "offboarding" && (
                    <Field label="Access ends at" htmlFor="runbook-cutoff" hint={timeZone ? `On the last day, ${timeZone} time` : "On the last day"}>
                      <Input id="runbook-cutoff" name="cutoffTime" type="time" required defaultValue={cutoffAt ? timeIn(cutoffAt, timeZone) : "17:00"} />
                    </Field>
                  )}
                  {error && (
                    <p role="alert" className="text-[0.82rem] text-destructive">
                      {error}
                    </p>
                  )}
                  <div className="mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                    <Dialog.Close className={SECONDARY}>Keep the date</Dialog.Close>
                    <button type="submit" disabled={pending} className={PRIMARY}>
                      {pending ? "Changing…" : "Change date"}
                    </button>
                  </div>
                </form>
              </Dialog.Popup>
            </Dialog.Portal>
          </Dialog.Root>
        )}

        <AlertDialog.Root open={cancelOpen} onOpenChange={(open) => (setCancelOpen(open), setError(null))}>
          <AlertDialog.Trigger className={SECONDARY}>Cancel runbook</AlertDialog.Trigger>
          <AlertDialog.Portal>
            <AlertDialog.Backdrop className={BACKDROP} />
            <AlertDialog.Popup className={POPUP}>
              <AlertDialog.Title className="text-base font-medium">Cancel this runbook?</AlertDialog.Title>
              <AlertDialog.Description className="text-[0.85rem] text-muted-foreground">
                Every open task closes, and so does this ticket. Finished tasks stay as they are.
              </AlertDialog.Description>
              <form action={cancel} className="grid gap-3">
                <Field label="Reason (optional)" htmlFor="runbook-cancel-reason">
                  <Input id="runbook-cancel-reason" name="reason" maxLength={500} placeholder="Offer withdrawn" />
                </Field>
                {error && (
                  <p role="alert" className="text-[0.82rem] text-destructive">
                    {error}
                  </p>
                )}
                <div className="mt-1 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                  <AlertDialog.Close className={SECONDARY}>Keep runbook</AlertDialog.Close>
                  <button type="submit" disabled={pending} className={DANGER}>
                    {pending ? "Cancelling…" : "Cancel runbook"}
                  </button>
                </div>
              </form>
            </AlertDialog.Popup>
          </AlertDialog.Portal>
        </AlertDialog.Root>
      </div>
      <p role="status" aria-live="polite" className={cn("text-[0.8rem] text-muted-foreground", !status && "sr-only")}>
        {status}
      </p>
    </div>
  );
}
