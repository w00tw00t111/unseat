"use client";

// The buttons under the builder's settings: save a new report, save changes
// to one you can edit, save your own copy, pin it to a dashboard, and (for
// admins) share it with the team. The rules are enforced by the service;
// these only offer what the person is allowed to do.

import { ChevronDown, Ellipsis, LayoutGrid, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  copyReportAction,
  createReportAction,
  deleteReportAction,
  pinReportAction,
  setReportVisibilityAction,
  updateReportAction,
} from "@/app/(app)/reports/actions";
import { Field, Input } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { builderQuery } from "@/lib/reports/builder-params";
import type { ReportDefinitionInput } from "@/lib/reports/definition";
import type { SavedReportDto } from "@/lib/services/reports-saved";
import { cn } from "@/lib/utils";
import { useBuilder } from "./builder-form";

type PinTarget = { id: string; name: string; visibility: "private" | "shared" };
type Status = { tone: "error" | "success"; text: string } | null;

const BUTTON = "h-11 sm:h-8";

function StatusLine({ status }: { status: Status }) {
  return (
    <p role="status" aria-live="polite" className={cn("min-h-4 text-[0.78rem] leading-snug", status?.tone === "error" ? "text-destructive" : "text-muted-foreground")}>
      {status?.text}
    </p>
  );
}

/** On /reports/new: name it and save it. */
export function SaveNewReport({ isAdmin }: { isAdmin: boolean }) {
  const { definition, pending } = useBuilder();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" className={BUTTON} disabled={pending} onClick={() => setOpen(true)}>
        Save report
      </Button>
      <NameDialog open={open} onOpenChange={setOpen} mode="create" definition={definition} isAdmin={isAdmin} />
    </>
  );
}

/** On a saved report: save changes, save a copy, pin, share, rename, delete. */
export function SavedReportControls({ report, isAdmin, pinTargets }: { report: SavedReportDto; isAdmin: boolean; pinTargets: PinTarget[] }) {
  const router = useRouter();
  const { definition, pending } = useBuilder();
  const [busy, startTransition] = useTransition();
  const [status, setStatus] = useState<Status>(null);
  const [dialog, setDialog] = useState<null | "copy" | "rename" | "delete" | "new-dashboard">(null);
  const changed = builderQuery(definition) !== builderQuery(report.definition);

  const run = (work: () => Promise<{ ok: boolean; message: string }>, after?: () => void) =>
    startTransition(async () => {
      const result = await work();
      setStatus({ tone: result.ok ? "success" : "error", text: result.message });
      if (result.ok) after?.();
    });

  const saveChanges = () => run(() => updateReportAction({ id: report.id, definition: definition as never }), () => router.replace(`/reports/saved/${report.id}`, { scroll: false }));
  const pin = (dashboardId: string) => run(() => pinReportAction({ reportId: report.id, dashboardId }));
  const share = (visibility: "private" | "shared") => run(() => setReportVisibilityAction(report.id, visibility));
  // A shared dashboard can only show shared reports, so only offer those to a private report.
  const targets = pinTargets.filter((t) => report.visibility === "shared" || t.visibility === "private");

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {report.canEdit ? (
          <Button type="button" className={BUTTON} disabled={!changed || pending || busy} onClick={saveChanges}>
            Save changes
          </Button>
        ) : (
          <Button type="button" className={BUTTON} disabled={pending || busy} onClick={() => setDialog("copy")}>
            Save my own copy
          </Button>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger render={<Button type="button" variant="outline" className={BUTTON} disabled={busy} />}>
            <LayoutGrid aria-hidden />
            Pin
            <ChevronDown aria-hidden className="text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-60">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Pin to a dashboard</DropdownMenuLabel>
              {targets.map((t) => (
                <DropdownMenuItem key={t.id} onClick={() => pin(t.id)}>
                  <span className="truncate">{t.name}</span>
                  {t.visibility === "shared" && <span className="ml-auto text-[0.72rem] text-muted-foreground">Team</span>}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
            {targets.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem onClick={() => setDialog("new-dashboard")}>
              <Plus aria-hidden />
              New dashboard
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger render={<Button type="button" variant="outline" size="icon" className="size-11 sm:size-8" aria-label="More report actions" disabled={busy} />}>
            <Ellipsis aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {report.canEdit && <DropdownMenuItem onClick={() => setDialog("rename")}>Rename</DropdownMenuItem>}
            {report.canEdit && <DropdownMenuItem onClick={() => setDialog("copy")}>Save as a new report</DropdownMenuItem>}
            {report.canShare &&
              (report.visibility === "private" ? (
                <DropdownMenuItem onClick={() => share("shared")}>Share with the team</DropdownMenuItem>
              ) : (
                <DropdownMenuItem onClick={() => share("private")}>Stop sharing</DropdownMenuItem>
              ))}
            {report.canEdit && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => setDialog("delete")}>
                  Delete
                </DropdownMenuItem>
              </>
            )}
            {!report.canEdit && !report.canShare && <p className="px-2 py-1.5 text-[0.78rem] text-muted-foreground">Only admins can change shared reports.</p>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <StatusLine status={status} />

      <NameDialog
        open={dialog === "copy"}
        onOpenChange={(o) => setDialog(o ? "copy" : null)}
        mode="copy"
        definition={definition}
        isAdmin={isAdmin}
        initialName={copyName(report.name)}
        initialDescription={report.description}
        sourceId={report.id}
        unchanged={!changed}
      />
      <NameDialog
        open={dialog === "rename"}
        onOpenChange={(o) => setDialog(o ? "rename" : null)}
        mode="rename"
        definition={definition}
        isAdmin={isAdmin}
        initialName={report.name}
        initialDescription={report.description}
        sourceId={report.id}
      />
      <NewDashboardDialog open={dialog === "new-dashboard"} onOpenChange={(o) => setDialog(o ? "new-dashboard" : null)} reportId={report.id} onDone={setStatus} />
      <Dialog open={dialog === "delete"} onOpenChange={(o) => setDialog(o ? "delete" : null)}>
        <DialogContent className="p-5">
          <DialogHeader>
            <DialogTitle>Delete &quot;{report.name}&quot;?</DialogTitle>
            <DialogDescription>
              {report.visibility === "shared" ? "The whole team loses this report, and it comes off every dashboard it's pinned to." : "It also comes off any dashboard it's pinned to."} This can&apos;t be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="-mx-5 -mb-5">
            <Button type="button" variant="outline" className={BUTTON} onClick={() => setDialog(null)}>
              Keep it
            </Button>
            <Button
              type="button"
              variant="destructive"
              className={BUTTON}
              disabled={busy}
              onClick={() => run(() => deleteReportAction(report.id), () => router.push("/reports/saved"))}
            >
              Delete report
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

const copyName = (name: string) => (`${name} (copy)`.length <= 120 ? `${name} (copy)` : `${name.slice(0, 113)} (copy)`);

/** Name (and describe) a report: when saving a new one, a copy, or renaming. */
function NameDialog({
  open,
  onOpenChange,
  mode,
  definition,
  isAdmin,
  initialName = "",
  initialDescription = null,
  sourceId,
  unchanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "copy" | "rename";
  definition: ReportDefinitionInput;
  isAdmin: boolean;
  initialName?: string;
  initialDescription?: string | null;
  sourceId?: string;
  /** For a copy: the settings match the original, so copy it as it is. */
  unchanged?: boolean;
}) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<{ message: string; issues: Record<string, string> } | null>(null);

  const submit = (form: FormData) => {
    const name = String(form.get("name") ?? "");
    const description = String(form.get("description") ?? "") || null;
    const shared = form.get("shared") === "on";
    startTransition(async () => {
      const result =
        mode === "rename"
          ? await updateReportAction({ id: sourceId!, name, description })
          : mode === "copy" && unchanged
            ? await copyReportAction({ id: sourceId!, name })
            : await createReportAction({ name, description, definition: definition as never, shared });
      if (!result.ok) return setError({ message: result.message, issues: result.issues });
      setError(null);
      onOpenChange(false);
      if (mode !== "rename") router.push(`/reports/saved/${result.data.id}`);
    });
  };

  const title = mode === "create" ? "Save report" : mode === "copy" ? "Save as a new report" : "Rename report";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="p-5 sm:max-w-md">
        <form action={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{mode === "rename" ? "Settings stay as they are." : "Only you can see it unless an admin shares it."}</DialogDescription>
          </DialogHeader>
          <Field label="Name" htmlFor="report-name" error={error?.issues.name}>
            <Input id="report-name" name="name" defaultValue={initialName} required maxLength={120} autoFocus aria-invalid={!!error?.issues.name} />
          </Field>
          <Field label="Description (optional)" htmlFor="report-description" error={error?.issues.description}>
            <Input id="report-description" name="description" defaultValue={initialDescription ?? ""} maxLength={500} />
          </Field>
          {isAdmin && mode === "create" && (
            <label className="flex items-start gap-2.5 text-[0.85rem]">
              <Checkbox name="shared" className="mt-0.5" />
              <span>
                Share with the team
                <span className="block text-[0.78rem] text-muted-foreground">Everyone can see it; only admins can change it.</span>
              </span>
            </label>
          )}
          {error && !error.issues.name && !error.issues.description && (
            <p role="alert" className="text-[0.8rem] text-destructive">
              {error.message}
            </p>
          )}
          <DialogFooter className="-mx-5 -mb-5">
            <Button type="button" variant="outline" className={BUTTON} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" className={BUTTON} disabled={busy}>
              {mode === "rename" ? "Save name" : "Save report"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NewDashboardDialog({ open, onOpenChange, reportId, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; reportId: string; onDone: (s: Status) => void }) {
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="p-5 sm:max-w-md">
        <form
          action={(form) =>
            startTransition(async () => {
              const result = await pinReportAction({ reportId, newDashboardName: String(form.get("name") ?? "") });
              if (!result.ok) return setError(result.message);
              setError(null);
              onOpenChange(false);
              onDone({ tone: "success", text: result.message });
            })
          }
          className="grid gap-4"
        >
          <DialogHeader>
            <DialogTitle>New dashboard</DialogTitle>
            <DialogDescription>It starts private to you, with this report on it.</DialogDescription>
          </DialogHeader>
          <Field label="Name" htmlFor="dashboard-name" error={error ?? undefined}>
            <Input id="dashboard-name" name="name" required maxLength={120} autoFocus />
          </Field>
          <DialogFooter className="-mx-5 -mb-5">
            <Button type="button" variant="outline" className={BUTTON} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" className={BUTTON} disabled={busy}>
              Make dashboard
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
