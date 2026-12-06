"use client";

// The /settings/departments screen: the department tree with indentation,
// each department's people (with a lead switch), and the archived ones.
// Every change goes through a server action to the teams service, which
// enforces the rules (three levels, no loops, what can be archived); this
// screen only offers the choices that would pass.

import { ChevronRight, MoreHorizontal, Plus, RotateCcw, Star, X } from "lucide-react";
import { useId, useState, useTransition } from "react";
import {
  addMemberAction,
  archiveDepartmentAction,
  removeMemberAction,
  restoreDepartmentAction,
  setDefaultDepartmentAction,
  setMemberRoleAction,
  type DepartmentActionResult,
} from "@/app/(app)/settings/departments/actions";
import { Select } from "@/components/shell/form-controls";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import type { TeamDto, TeamMemberDto } from "@/lib/services/teams";
import { cn } from "@/lib/utils";
import { DepartmentDialog } from "./department-dialog";

type Person = { id: string; name: string; email: string };

const HOVER = "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground";
const ICON_BUTTON = cn(
  "press grid size-11 place-items-center rounded-lg text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40 sm:size-8",
  HOVER,
);
const SMALL_BUTTON = cn(
  "press inline-flex h-11 items-center gap-1.5 rounded-lg border bg-card px-3 text-[0.82rem] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 sm:h-8",
  "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary",
);

export function DepartmentsManager({
  departments,
  members,
  staff,
}: {
  departments: TeamDto[];
  members: Record<string, TeamMemberDto[]>;
  staff: Person[];
}) {
  const active = departments.filter((d) => !d.archived);
  const archived = departments.filter((d) => d.archived);
  const [open, setOpen] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ key: number; open: boolean; editing: TeamDto | null; parentId: string | null }>({
    key: 0,
    open: false,
    editing: null,
    parentId: null,
  });
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const run = (work: () => Promise<DepartmentActionResult>) =>
    start(async () => {
      const result = await work();
      setStatus({ ok: result.ok, text: result.message });
    });

  const openDialog = (editing: TeamDto | null, parentId: string | null = null) =>
    setDialog((d) => ({ key: d.key + 1, open: true, editing, parentId }));

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-xl">
          <h2 className="text-lg">Departments</h2>
          <p className="mt-1 text-[0.88rem] text-muted-foreground">
            Agents see the tickets of their departments and every sub-department below them. New tickets land in the default
            department.
          </p>
        </div>
        <button
          type="button"
          onClick={() => openDialog(null)}
          className="press inline-flex h-11 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85"
        >
          <Plus aria-hidden className="size-4" />
          Add department
        </button>
      </div>

      <ul aria-label="Departments" className="divide-y rounded-xl border bg-card">
        {active.map((dept) => {
          const people = members[dept.id] ?? [];
          const leads = people.filter((p) => p.role === "lead").length;
          const expanded = open === dept.id;
          const panelId = `dept-${dept.id}-people`;
          return (
            <li key={dept.id}>
              <div className="flex items-center gap-2 py-2 pr-2 sm:gap-3 sm:pr-3" style={{ paddingLeft: `calc(0.5rem + ${dept.depth} * 1.5rem)` }}>
                {dept.depth > 0 && <span aria-hidden className="-mr-1 h-5 w-3 shrink-0 self-start rounded-bl-md border-b border-l border-border" />}
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={panelId}
                  onClick={() => setOpen(expanded ? null : dept.id)}
                  className={cn("press flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:min-h-9", HOVER)}
                >
                  <ChevronRight
                    aria-hidden
                    className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-[var(--ease-out)]", expanded && "rotate-90")}
                  />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="truncate text-sm font-medium">{dept.name}</span>
                      {dept.isDefault && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-secondary px-1.5 py-0.5 text-[0.7rem] text-foreground">
                          <Star aria-hidden className="size-3" />
                          Default
                        </span>
                      )}
                    </span>
                    <span className="block text-[0.78rem] text-muted-foreground">
                      {people.length === 1 ? "1 person" : `${people.length} people`}
                      {leads > 0 && ` · ${leads === 1 ? "1 lead" : `${leads} leads`}`}
                    </span>
                  </span>
                </button>

                <button type="button" onClick={() => openDialog(dept)} className={SMALL_BUTTON} aria-label={`Edit ${dept.label}`}>
                  Edit
                </button>
                <DropdownMenu>
                  <DropdownMenuTrigger className={ICON_BUTTON} aria-label={`More for ${dept.label}`} disabled={pending}>
                    <MoreHorizontal aria-hidden className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="w-56">
                    <DropdownMenuItem disabled={dept.depth >= 2} onClick={() => openDialog(null, dept.id)}>
                      Add a sub-department
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={dept.isDefault} onClick={() => run(() => setDefaultDepartmentAction(dept.id))}>
                      Make default for new tickets
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" disabled={dept.isDefault} onClick={() => run(() => archiveDepartmentAction(dept.id))}>
                      Archive
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {expanded && (
                <People
                  id={panelId}
                  dept={dept}
                  people={people}
                  staff={staff}
                  pending={pending}
                  onAction={run}
                />
              )}
            </li>
          );
        })}
      </ul>

      <p
        role="status"
        aria-live="polite"
        className={cn("mt-2 min-h-5 text-[0.8rem]", status?.ok === false ? "text-destructive" : "text-muted-foreground")}
      >
        {pending ? "Saving…" : status?.text}
      </p>

      {archived.length > 0 && (
        <section aria-labelledby="archived-departments" className="mt-8">
          <h3 id="archived-departments" className="text-[0.9rem] font-medium">
            Archived
          </h3>
          <p className="mt-1 mb-3 text-[0.82rem] text-muted-foreground">
            Kept on old tickets and reports, but can&apos;t be picked. Their people still see their old tickets.
          </p>
          <ul className="divide-y rounded-xl border bg-card">
            {archived.map((dept) => (
              <li key={dept.id} className="flex items-center gap-3 px-3 py-2 sm:px-4">
                <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{dept.label}</span>
                <button type="button" disabled={pending} onClick={() => run(() => restoreDepartmentAction(dept.id))} className={SMALL_BUTTON}>
                  <RotateCcw aria-hidden className="size-3.5" />
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <DepartmentDialog
        key={dialog.key}
        open={dialog.open}
        onOpenChange={(o) => setDialog((d) => ({ ...d, open: o }))}
        editing={dialog.editing}
        initialParentId={dialog.parentId}
        departments={active}
        onSaved={(message) => setStatus({ ok: true, text: message })}
      />
    </div>
  );
}

/** One department's people: lead switch, remove, and add someone. */
function People({
  id,
  dept,
  people,
  staff,
  pending,
  onAction,
}: {
  id: string;
  dept: TeamDto;
  people: TeamMemberDto[];
  staff: Person[];
  pending: boolean;
  onAction: (work: () => Promise<DepartmentActionResult>) => void;
}) {
  const selectId = useId();
  const candidates = staff.filter((s) => !people.some((p) => p.userId === s.id));
  const [adding, setAdding] = useState("");

  return (
    <div id={id} className="enter-row border-t bg-background/40 py-3 pr-3 sm:pr-4" style={{ paddingLeft: `calc(2.25rem + ${dept.depth} * 1.5rem)` }}>
      {people.length === 0 ? (
        <p className="text-[0.82rem] text-muted-foreground">Nobody yet. Only admins see this department&apos;s tickets until you add people.</p>
      ) : (
        <ul aria-label={`People in ${dept.label}`} className="grid gap-1">
          {people.map((p) => (
            <li key={p.userId} className="flex items-center gap-3">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{p.name}</span>
                <span className="block truncate text-[0.75rem] text-muted-foreground">{p.email}</span>
              </span>
              <label className="flex min-h-11 items-center gap-2 text-[0.8rem] text-muted-foreground sm:min-h-8">
                <Switch
                  checked={p.role === "lead"}
                  disabled={pending}
                  onCheckedChange={(on) => onAction(() => setMemberRoleAction(dept.id, p.userId, on))}
                  aria-label={`${p.name} leads ${dept.label}`}
                />
                Lead
              </label>
              <button
                type="button"
                disabled={pending}
                onClick={() => onAction(() => removeMemberAction(dept.id, p.userId))}
                className={ICON_BUTTON}
                aria-label={`Remove ${p.name} from ${dept.label}`}
              >
                <X aria-hidden className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {candidates.length > 0 && (
        <form
          className="mt-3 flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!adding) return;
            const userId = adding;
            setAdding("");
            onAction(() => addMemberAction(dept.id, userId));
          }}
        >
          <label htmlFor={selectId} className="sr-only">
            Add someone to {dept.label}
          </label>
          <Select id={selectId} value={adding} onChange={(e) => setAdding(e.target.value)} className="w-auto min-w-48 flex-1 sm:flex-none">
            <option value="">Add someone…</option>
            {candidates.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name || s.email}
              </option>
            ))}
          </Select>
          <button type="submit" disabled={!adding || pending} className={SMALL_BUTTON}>
            Add
          </button>
        </form>
      )}
    </div>
  );
}
