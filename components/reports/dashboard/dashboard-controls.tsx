"use client";

// The controls on a dashboard: its date range, sharing, renaming, copying
// and deleting, plus each tile's menu (size, order, remove). The service
// decides who may do what; these only offer what the person can do.

import { ArrowDown, ArrowUp, Ellipsis } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import {
  copyDashboardAction,
  createDashboardAction,
  deleteDashboardAction,
  removeTileAction,
  setDashboardVisibilityAction,
  updateDashboardAction,
  updateTileAction,
} from "@/app/(app)/reports/actions";
import { Field, Input, Select } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { RANGE_PRESETS, type RangePresetValue } from "@/lib/reports/definition";
import type { DashboardDto } from "@/lib/services/reports-saved";
import { cn } from "@/lib/utils";

const BUTTON = "h-11 sm:h-8";
type Status = { tone: "error" | "success"; text: string } | null;

function useAction() {
  const [busy, startTransition] = useTransition();
  const [status, setStatus] = useState<Status>(null);
  const run = (work: () => Promise<{ ok: boolean; message: string }>, after?: () => void) =>
    startTransition(async () => {
      const result = await work();
      setStatus({ tone: result.ok ? "success" : "error", text: result.message });
      if (result.ok) after?.();
    });
  return { busy, status, run };
}

function StatusLine({ status }: { status: Status }) {
  return (
    <p role="status" aria-live="polite" className={cn("text-[0.78rem]", status?.tone === "error" ? "text-destructive" : "text-muted-foreground")}>
      {status?.text}
    </p>
  );
}

/**
 * The date range for every tile. Someone who can edit the dashboard saves
 * it; anyone else just views a different range (kept in the URL).
 */
export function DashboardRange({ dashboard, viewing }: { dashboard: DashboardDto; viewing: RangePresetValue | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const { busy, status, run } = useAction();
  const value = viewing ?? dashboard.range ?? "own";
  // Show the new choice straight away, while it saves or the page reloads.
  const [choice, setChoice] = useState(value);
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    setShown(value);
    setChoice(value);
  }
  return (
    <div className="flex items-center gap-2">
      <label htmlFor="dashboard-range" className="text-[0.8rem] text-muted-foreground">
        Dates
      </label>
      <Select
        id="dashboard-range"
        className="w-auto min-w-40"
        value={choice}
        disabled={busy}
        onChange={(e) => {
          const next = e.target.value;
          setChoice(next);
          if (dashboard.canEdit) {
            run(async () => {
              const result = await updateDashboardAction({ id: dashboard.id, range: next === "own" ? null : (next as RangePresetValue) });
              return result.ok ? { ok: true, message: "Saved the dates for everyone who opens it" } : result;
            });
          } else {
            const q = new URLSearchParams(search.toString());
            if (next === (dashboard.range ?? "own")) q.delete("range");
            else q.set("range", next);
            router.replace(q.size ? `${pathname}?${q}` : pathname, { scroll: false });
          }
        }}
      >
        <option value="own">Each report&apos;s own</option>
        {RANGE_PRESETS.map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
      </Select>
      <StatusLine status={status} />
    </div>
  );
}

export function DashboardMenu({ dashboard }: { dashboard: DashboardDto }) {
  const router = useRouter();
  const { busy, status, run } = useAction();
  const [dialog, setDialog] = useState<null | "rename" | "delete">(null);
  return (
    <div className="flex items-center gap-2">
      <StatusLine status={status} />
      {!dashboard.canEdit && (
        <Button type="button" variant="outline" className={BUTTON} disabled={busy} onClick={() => run(() => copyDashboardAction(dashboard.id), undefined)}>
          Save my own copy
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="outline" size="icon" className="size-11 sm:size-8" aria-label="More dashboard actions" disabled={busy} />}>
          <Ellipsis aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {dashboard.canEdit && <DropdownMenuItem onClick={() => setDialog("rename")}>Rename</DropdownMenuItem>}
          <DropdownMenuItem
            onClick={() =>
              run(async () => {
                const result = await copyDashboardAction(dashboard.id);
                if (result.ok) router.push(`/reports/dashboards/${result.data.id}`);
                return result;
              })
            }
          >
            Make a copy
          </DropdownMenuItem>
          {dashboard.canShare &&
            (dashboard.visibility === "private" ? (
              <DropdownMenuItem onClick={() => run(() => setDashboardVisibilityAction(dashboard.id, "shared"))}>Share with everyone</DropdownMenuItem>
            ) : (
              <DropdownMenuItem onClick={() => run(() => setDashboardVisibilityAction(dashboard.id, "private"))}>Stop sharing</DropdownMenuItem>
            ))}
          {dashboard.canEdit && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => setDialog("delete")}>
                Delete
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <DashboardNameDialog open={dialog === "rename"} onOpenChange={(o) => setDialog(o ? "rename" : null)} dashboard={dashboard} />
      <Dialog open={dialog === "delete"} onOpenChange={(o) => setDialog(o ? "delete" : null)}>
        <DialogContent className="p-5">
          <DialogHeader>
            <DialogTitle>Delete &quot;{dashboard.name}&quot;?</DialogTitle>
            <DialogDescription>The reports on it stay saved; only the dashboard goes. This can&apos;t be undone.</DialogDescription>
          </DialogHeader>
          <DialogFooter className="-mx-5 -mb-5">
            <Button type="button" variant="outline" className={BUTTON} onClick={() => setDialog(null)}>
              Keep it
            </Button>
            <Button type="button" variant="destructive" className={BUTTON} disabled={busy} onClick={() => run(() => deleteDashboardAction(dashboard.id), () => router.push("/reports/dashboards"))}>
              Delete dashboard
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Make a new dashboard (with no dashboard given) or rename one. */
export function DashboardNameDialog({ open, onOpenChange, dashboard, isAdmin }: { open: boolean; onOpenChange: (o: boolean) => void; dashboard?: DashboardDto; isAdmin?: boolean }) {
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<{ message: string; issues: Record<string, string> } | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="p-5 sm:max-w-md">
        <form
          className="grid gap-4"
          action={(form) =>
            startTransition(async () => {
              const name = String(form.get("name") ?? "");
              const description = String(form.get("description") ?? "") || null;
              const result = dashboard
                ? await updateDashboardAction({ id: dashboard.id, name, description })
                : await createDashboardAction({ name, description, shared: form.get("shared") === "on" });
              if (!result.ok) return setError({ message: result.message, issues: result.issues });
              setError(null);
              onOpenChange(false);
              if (!dashboard) router.push(`/reports/dashboards/${result.data.id}`);
            })
          }
        >
          <DialogHeader>
            <DialogTitle>{dashboard ? "Rename dashboard" : "New dashboard"}</DialogTitle>
            <DialogDescription>{dashboard ? "The tiles stay as they are." : "Pin saved reports to it from each report's page."}</DialogDescription>
          </DialogHeader>
          <Field label="Name" htmlFor="dashboard-name" error={error?.issues.name}>
            <Input id="dashboard-name" name="name" defaultValue={dashboard?.name} required maxLength={120} autoFocus />
          </Field>
          <Field label="Description (optional)" htmlFor="dashboard-description" error={error?.issues.description}>
            <Input id="dashboard-description" name="description" defaultValue={dashboard?.description ?? ""} maxLength={500} />
          </Field>
          {!dashboard && isAdmin && (
            <label className="flex items-start gap-2.5 text-[0.85rem]">
              <Checkbox name="shared" className="mt-0.5" />
              <span>
                Share with everyone
                <span className="block text-[0.78rem] text-muted-foreground">A shared dashboard can only show shared reports.</span>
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
              {dashboard ? "Save name" : "Make dashboard"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function NewDashboardButton({ isAdmin }: { isAdmin: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" className="press h-11 sm:h-9" onClick={() => setOpen(true)}>
        New dashboard
      </Button>
      <DashboardNameDialog open={open} onOpenChange={setOpen} isAdmin={isAdmin} />
    </>
  );
}

const SIZES = [
  { value: "third", label: "Small (a third)" },
  { value: "half", label: "Medium (half)" },
  { value: "full", label: "Large (full width)" },
] as const;

/** One tile's menu: size, move earlier or later, take it off. */
export function TileMenu({ tileId, size, first, last, name }: { tileId: string; size: "third" | "half" | "full"; first: boolean; last: boolean; name: string }) {
  const { busy, status, run } = useAction();
  return (
    <>
      {status?.tone === "error" && <StatusLine status={status} />}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon" className="size-11 text-muted-foreground sm:size-7" aria-label={`Tile options for ${name}`} disabled={busy} />}>
          <Ellipsis aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Size</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={size} onValueChange={(v) => run(() => updateTileAction({ id: tileId, size: v as typeof size }))}>
              {SIZES.map((s) => (
                <DropdownMenuRadioItem key={s.value} value={s.value} closeOnClick>
                  {s.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={first} onClick={() => run(() => updateTileAction({ id: tileId, move: "up" }))}>
            <ArrowUp aria-hidden />
            Move earlier
          </DropdownMenuItem>
          <DropdownMenuItem disabled={last} onClick={() => run(() => updateTileAction({ id: tileId, move: "down" }))}>
            <ArrowDown aria-hidden />
            Move later
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => run(() => removeTileAction(tileId))}>
            Take off the dashboard
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
