"use client";

// Add or edit a department: its name and where it sits in the tree. The
// parent list only offers places that keep the tree valid (not under itself
// or its own sub-departments, at most three levels); the service checks again.

import { useId, useState, useTransition } from "react";
import { saveDepartmentAction } from "@/app/(app)/settings/departments/actions";
import { FormMessage, Input, Label, Select } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { TeamDto } from "@/lib/services/teams";

const MAX_DEPTH = 3;

/** How many levels a department's subtree has (1 with no sub-departments). */
function height(id: string, all: TeamDto[]): number {
  const kids = all.filter((d) => d.parentId === id);
  return 1 + Math.max(0, ...kids.map((k) => height(k.id, all)));
}

/** True when `id` is `ancestor` or sits somewhere below it. */
function isWithin(id: string, ancestor: string, all: TeamDto[]): boolean {
  const parents = new Map(all.map((d) => [d.id, d.parentId]));
  for (let at: string | null | undefined = id, i = 0; at && i < 10; at = parents.get(at), i++) if (at === ancestor) return true;
  return false;
}

export function DepartmentDialog({
  open,
  onOpenChange,
  editing,
  initialParentId,
  departments,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing: TeamDto | null;
  initialParentId: string | null;
  departments: TeamDto[];
  onSaved: (message: string) => void;
}) {
  const ids = useId();
  const [name, setName] = useState(editing?.name ?? "");
  const [parentId, setParentId] = useState<string>(editing?.parentId ?? initialParentId ?? "");
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const levels = editing ? height(editing.id, departments) : 1;
  const parents = departments.filter((d) => !(editing && isWithin(d.id, editing.id, departments)) && d.depth + 1 + levels <= MAX_DEPTH);

  const save = () =>
    start(async () => {
      const result = await saveDepartmentAction({ id: editing?.id, name, parentId: parentId || null });
      if (result.ok) {
        onSaved(result.message);
        onOpenChange(false);
      } else {
        setIssues(result.issues);
        setError(Object.keys(result.issues).length ? null : result.message);
      }
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="p-5 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-lg">{editing ? `Edit "${editing.name}"` : "Add a department"}</DialogTitle>
          <DialogDescription>People in a department also see the tickets of the departments below it.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          {error && <FormMessage tone="error">{error}</FormMessage>}
          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-name`}>Name</Label>
            <Input
              id={`${ids}-name`}
              value={name}
              maxLength={80}
              autoComplete="off"
              autoFocus
              onChange={(e) => setName(e.target.value)}
              aria-invalid={!!issues.name}
              aria-describedby={issues.name ? `${ids}-name-error` : undefined}
            />
            {issues.name && (
              <p id={`${ids}-name-error`} className="text-[0.8rem] text-destructive">
                {issues.name}
              </p>
            )}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-parent`}>Inside</Label>
            <Select
              id={`${ids}-parent`}
              value={parentId}
              onChange={(e) => setParentId(e.target.value)}
              aria-invalid={!!issues.parentId}
              aria-describedby={`${ids}-parent-hint`}
            >
              <option value="">Nothing (a top-level department)</option>
              {parents.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </Select>
            <p id={`${ids}-parent-hint`} className={issues.parentId ? "text-[0.8rem] text-destructive" : "text-[0.8rem] text-muted-foreground"}>
              {issues.parentId ?? "Up to three levels, like IT › Infrastructure › Network."}
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" className="press h-11 sm:h-9" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" className="press h-11 sm:h-9" disabled={pending}>
              {pending ? "Saving…" : editing ? "Save" : "Add department"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
