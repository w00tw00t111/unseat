"use client";

// The ticket's department (a team in the code). Anyone who can see a ticket
// may move it to any department. If the mover wouldn't see it there (not
// their department, not assigned to them, not added to it), they're asked
// first, because the ticket then leaves their inbox for good.

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useState } from "react";
import { Label, Select } from "@/components/shell/form-controls";
import { cn } from "@/lib/utils";

export type DepartmentOption = { id: string; name: string; label: string; depth: number };

/** An em space: native select options can't be styled, so sub-departments are indented with these. */
export const INDENT = String.fromCharCode(0x2003);

const BUTTON =
  "press inline-flex h-11 items-center justify-center rounded-lg px-3.5 text-[0.85rem] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9";

export function DepartmentField({
  current,
  departments,
  keepsAccess,
  disabled,
  onMove,
}: {
  current: { id: string; name: string } | null;
  /** Active departments in tree order. */
  departments: DepartmentOption[];
  /** Departments the mover still sees the ticket in, or "all" (admin, assignee, added to it). */
  keepsAccess: "all" | string[];
  disabled: boolean;
  onMove: (teamId: string) => void;
}) {
  const [asking, setAsking] = useState<DepartmentOption | null>(null);
  // Bumped to put the select back to the saved department after "Keep it here".
  const [reset, setReset] = useState(0);
  const options = current && !departments.some((d) => d.id === current.id)
    ? [{ id: current.id, name: current.name, label: current.name, depth: 0 }, ...departments]
    : departments;

  const choose = (id: string) => {
    const target = departments.find((d) => d.id === id);
    if (!target) return;
    if (keepsAccess !== "all" && !keepsAccess.includes(id)) setAsking(target);
    else onMove(id);
  };

  return (
    <div className="grid gap-1.5">
      <Label htmlFor="ticket-department">Department</Label>
      <Select
        key={reset}
        id="ticket-department"
        defaultValue={current?.id ?? ""}
        disabled={disabled}
        onChange={(e) => choose(e.target.value)}
      >
        {!current && <option value="">No department</option>}
        {options.map((d) => (
          // Native selects can't style options, so sub-departments are indented with spaces.
          <option key={d.id} value={d.id} disabled={!departments.some((a) => a.id === d.id)}>
            {INDENT.repeat(d.depth)}
            {d.name}
          </option>
        ))}
      </Select>

      <AlertDialog.Root
        open={asking !== null}
        onOpenChange={(open) => {
          if (open) return;
          setAsking(null);
          setReset((n) => n + 1);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="fixed inset-0 isolate z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
          <AlertDialog.Popup className="fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-3 rounded-xl bg-popover p-5 text-sm text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
            <AlertDialog.Title className="text-base font-medium">You won&apos;t see this ticket after moving it to another department</AlertDialog.Title>
            <AlertDialog.Description className="text-[0.85rem] text-muted-foreground">
              {asking?.label} isn&apos;t one of your departments. The ticket leaves your inbox, and only {asking?.name}, its assignee and admins
              will see it.
            </AlertDialog.Description>
            <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <AlertDialog.Close className={cn(BUTTON, "border bg-card [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary")}>Keep it here</AlertDialog.Close>
              <button
                type="button"
                onClick={() => {
                  if (asking) onMove(asking.id);
                  setAsking(null);
                }}
                className={cn(BUTTON, "bg-primary text-primary-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85")}
              >
                Move ticket
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}
