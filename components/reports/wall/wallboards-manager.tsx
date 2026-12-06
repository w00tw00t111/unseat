"use client";

// /reports/wallboards: admins make TV wallboards, each with a secret link.
// A link is shown once, when it's made; after that only its first
// characters are, so admins can tell screens apart. Rotate makes a new link
// (the old one stops at once); Turn off stops it without losing the settings.

import { Check, Copy, Ellipsis, Plus, Tv } from "lucide-react";
import { useState, useTransition } from "react";
import {
  createWallboardAction,
  deleteWallboardAction,
  revokeWallboardAction,
  rotateWallboardLinkAction,
  updateWallboardAction,
} from "@/app/(app)/reports/wallboards/actions";
import { FilterEditor, filterDefs } from "@/components/reports/builder/filter-editor";
import { Field, Input, Select } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { FieldFilters, ReportField } from "@/lib/reports/sql";
import { DEFAULT_TILES, WALLBOARD_TILE_INFO, WALLBOARD_TILES, type WallboardTileKind } from "@/lib/reports/wallboard-tiles";
import type { WallboardDto } from "@/lib/services/wallboards";
import { cn } from "@/lib/utils";

const BUTTON = "h-11 sm:h-8";
type Status = { tone: "error" | "success"; text: string } | null;
type Options = {
  fields: ReportField[];
  assignees: { id: string; name: string }[];
  categories: string[];
  teams: { id: string; label: string }[];
  /** "Created via" choices, labelled as the inbox labels them. */
  origins: { value: string; label: string }[];
};

const REFRESH = [30, 60, 120, 300, 600];

/** Report filters a wallboard doesn't take here: status (each tile decides) and department (its own picker). */
const NOT_ON_WALLBOARDS = new Set(["status", "team"]);
const refreshLabel = (s: number) => (s < 60 ? `Every ${s} seconds` : s === 60 ? "Every minute" : `Every ${s / 60} minutes`);

function ago(iso: string | null): string {
  if (!iso) return "Never opened";
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 2) return "On now";
  if (minutes < 60) return `Seen ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `Seen ${hours} h ago` : `Seen ${Math.round(hours / 24)} days ago`;
}

const STATUS_TEXT = { active: "On", revoked: "Turned off", expired: "Expired" } as const;

export function WallboardsManager({ boards, options }: { boards: WallboardDto[]; options: Options }) {
  const [editing, setEditing] = useState<WallboardDto | "new" | null>(null);
  const [link, setLink] = useState<{ name: string; path: string } | null>(null);
  const [status, setStatus] = useState<Status>(null);

  return (
    <>
      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl">Wallboards</h1>
          <p className="mt-1 max-w-2xl text-[0.85rem] text-muted-foreground">
            A live screen for the office TV. Each wallboard has a secret link that works without signing in, so it shows totals only: no ticket subjects or names.
          </p>
        </div>
        <Button type="button" className="press h-11 sm:h-9" onClick={() => setEditing("new")}>
          <Plus aria-hidden />
          New wallboard
        </Button>
      </div>
      <p role="status" aria-live="polite" className={cn("mt-3 min-h-5 text-[0.82rem]", status?.tone === "error" ? "text-destructive" : "text-muted-foreground")}>
        {status?.text}
      </p>

      {boards.length === 0 ? (
        <div className="mt-2 rounded-xl border border-dashed px-4 py-10 text-center text-[0.85rem] text-muted-foreground">
          <Tv aria-hidden className="mx-auto mb-3 size-6" />
          No wallboards yet. Make one, then open its link on the TV.
        </div>
      ) : (
        <ul aria-label="Wallboards" className="mt-2 divide-y overflow-hidden rounded-xl border bg-card">
          {boards.map((b) => (
            <BoardRow key={b.id} board={b} onEdit={() => setEditing(b)} onLink={(path) => setLink({ name: b.name, path })} onStatus={setStatus} />
          ))}
        </ul>
      )}

      {editing && (
        <BoardDialog
          board={editing === "new" ? null : editing}
          options={options}
          onClose={() => setEditing(null)}
          onCreated={(name, path) => setLink({ name, path })}
          onStatus={setStatus}
        />
      )}
      <LinkDialog link={link} onClose={() => setLink(null)} />
    </>
  );
}

function BoardRow({ board, onEdit, onLink, onStatus }: { board: WallboardDto; onEdit: () => void; onLink: (path: string) => void; onStatus: (s: Status) => void }) {
  const [busy, startTransition] = useTransition();
  const [confirm, setConfirm] = useState<null | "rotate" | "delete">(null);
  const run = <T,>(work: () => Promise<{ ok: true; message: string; data: T } | { ok: false; message: string }>, after?: (data: T) => void) =>
    startTransition(async () => {
      const result = await work();
      onStatus({ tone: result.ok ? "success" : "error", text: result.message });
      if (result.ok) after?.(result.data);
      setConfirm(null);
    });
  const tiles = board.tiles.map((t) => WALLBOARD_TILE_INFO[t].label).join(", ");
  const filters = Object.keys(board.filters).length + Object.keys(board.filters.custom ?? {}).length - (board.filters.custom ? 1 : 0);

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3" aria-label={board.name}>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2">
          <span className="text-[0.9rem] font-medium">{board.name}</span>
          <span
            className={cn(
              "rounded-md px-1.5 py-0.5 text-[0.7rem]",
              board.status === "active" ? "bg-success-soft text-success" : "bg-secondary text-muted-foreground",
            )}
          >
            {STATUS_TEXT[board.status]}
          </span>
        </p>
        <p className="mt-0.5 truncate text-[0.78rem] text-muted-foreground">
          {tiles}
          {filters > 0 && ` · ${filters === 1 ? "1 filter" : `${filters} filters`}`} · {refreshLabel(board.refreshSeconds).toLowerCase()}
        </p>
      </div>
      <p className="text-[0.75rem] text-muted-foreground tabular-nums">
        <span className="font-mono">{board.tokenPrefix}…</span> · {board.status === "active" ? ago(board.lastSeenAt) : board.status === "expired" ? "Link expired" : "Link off"}
        {board.expiresAt && board.status === "active" && ` · until ${new Date(board.expiresAt).toLocaleDateString("en", { month: "short", day: "numeric" })}`}
      </p>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon" className="size-11 sm:size-8" aria-label={`Actions for ${board.name}`} disabled={busy} />}>
          <Ellipsis aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem onClick={onEdit}>Edit</DropdownMenuItem>
          <DropdownMenuItem onClick={() => (board.status === "active" ? setConfirm("rotate") : run(() => rotateWallboardLinkAction(board.id), (d) => onLink(d.path)))}>
            {board.status === "active" ? "Make a new link" : "Turn on with a new link"}
          </DropdownMenuItem>
          {board.status === "active" && <DropdownMenuItem onClick={() => run(() => revokeWallboardAction(board.id))}>Turn the link off</DropdownMenuItem>}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setConfirm("delete")}>
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent className="p-5">
          <DialogHeader>
            <DialogTitle>{confirm === "rotate" ? `Make a new link for "${board.name}"?` : `Delete "${board.name}"?`}</DialogTitle>
            <DialogDescription>
              {confirm === "rotate"
                ? "The screen using the current link stops updating straight away. Open the new link on it instead."
                : "Its link stops working and its settings are gone. This can't be undone."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="-mx-5 -mb-5">
            <Button type="button" variant="outline" className={BUTTON} onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            {confirm === "rotate" ? (
              <Button type="button" className={BUTTON} disabled={busy} onClick={() => run(() => rotateWallboardLinkAction(board.id), (d) => onLink(d.path))}>
                Make new link
              </Button>
            ) : (
              <Button type="button" variant="destructive" className={BUTTON} disabled={busy} onClick={() => run(() => deleteWallboardAction(board.id))}>
                Delete wallboard
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </li>
  );
}

function BoardDialog({
  board,
  options,
  onClose,
  onCreated,
  onStatus,
}: {
  board: WallboardDto | null;
  options: Options;
  onClose: () => void;
  onCreated: (name: string, path: string) => void;
  onStatus: (s: Status) => void;
}) {
  const [busy, startTransition] = useTransition();
  const [tiles, setTiles] = useState<WallboardTileKind[]>(board?.tiles ?? DEFAULT_TILES);
  const [filters, setFilters] = useState<FieldFilters>(board?.filters ?? {});
  const [error, setError] = useState<{ message: string; issues: Record<string, string> } | null>(null);
  // Status isn't offered: each number decides which tickets count (open, resolved today...).
  // Departments get their own picker below.
  const defs = filterDefs(options.fields, options.assignees, options.categories, [], options.origins).filter((d) => !NOT_ON_WALLBOARDS.has(d.key));
  const chosenTeams = filters.team ?? [];
  const toggleTeam = (id: string, on: boolean) =>
    setFilters((f) => {
      const team = options.teams.map((t) => t.id).filter((t) => (t === id ? on : (f.team ?? []).includes(t)));
      const { team: _old, ...rest } = f; // eslint-disable-line @typescript-eslint/no-unused-vars
      return team.length ? { ...rest, team } : rest;
    });

  const toggle = (kind: WallboardTileKind, on: boolean) =>
    // Keep the standard order, so boards read the same way.
    setTiles((t) => WALLBOARD_TILES.filter((k) => (k === kind ? on : t.includes(k))));

  const submit = (form: FormData) =>
    startTransition(async () => {
      const expires = String(form.get("expires") ?? "keep");
      const expiresInDays = expires === "keep" ? undefined : expires === "never" ? null : Number(expires);
      const common = {
        name: String(form.get("name") ?? ""),
        tiles,
        filters: filters as never,
        refreshSeconds: Number(form.get("refresh")),
      };
      const result = board
        ? await updateWallboardAction({ id: board.id, ...common, ...(expiresInDays !== undefined && { expiresInDays }) })
        : await createWallboardAction({ ...common, expiresInDays: expiresInDays ?? null });
      if (!result.ok) return setError({ message: result.message, issues: result.issues });
      onStatus({ tone: "success", text: result.message });
      onClose();
      if (!board && "path" in result.data) onCreated(common.name, result.data.path);
    });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto p-5 sm:max-w-lg">
        <form action={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{board ? `Edit "${board.name}"` : "New wallboard"}</DialogTitle>
            <DialogDescription>{board ? "The screen picks up changes at its next refresh. The link stays the same." : "You'll get its link next. Open it on the TV."}</DialogDescription>
          </DialogHeader>
          <Field label="Name" htmlFor="wallboard-name" error={error?.issues.name}>
            <Input id="wallboard-name" name="name" defaultValue={board?.name ?? ""} placeholder="Service desk TV" required maxLength={120} autoFocus />
          </Field>

          <fieldset className="grid gap-2">
            <legend className="mb-1 text-[0.82rem]">Numbers to show</legend>
            <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
              {WALLBOARD_TILES.map((kind) => (
                <label key={kind} className="flex items-start gap-2.5 text-[0.85rem]">
                  <Checkbox checked={tiles.includes(kind)} onCheckedChange={(on) => toggle(kind, on)} className="mt-0.5" />
                  <span>
                    {WALLBOARD_TILE_INFO[kind].label}
                    <span className="block text-[0.75rem] leading-snug text-muted-foreground">{WALLBOARD_TILE_INFO[kind].help}</span>
                  </span>
                </label>
              ))}
            </div>
            {error?.issues.tiles && <p className="text-[0.8rem] text-destructive">{error.issues.tiles}</p>}
          </fieldset>

          {options.teams.length > 0 && (
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-[0.82rem]">Departments</legend>
              <div className="grid max-h-48 gap-x-4 gap-y-1 overflow-y-auto sm:grid-cols-2">
                {options.teams.map((t) => (
                  <label key={t.id} className="flex min-h-11 items-center gap-2.5 text-[0.85rem] sm:min-h-8">
                    <Checkbox checked={chosenTeams.includes(t.id)} onCheckedChange={(on) => toggleTeam(t.id, on)} />
                    <span className="min-w-0 break-words">{t.label}</span>
                  </label>
                ))}
              </div>
              <p className="text-[0.75rem] text-muted-foreground">
                {chosenTeams.length === 0 ? "None ticked: the screen counts every department." : "A department includes the ones under it."} A TV has no one signed in, so this decides what it shows.
              </p>
              {error?.issues.team && <p className="text-[0.8rem] text-destructive">{error.issues.team}</p>}
            </fieldset>
          )}

          <fieldset className="grid gap-2">
            <legend className="mb-1 text-[0.82rem]">Only count tickets where</legend>
            <FilterEditor value={filters} onChange={setFilters} defs={defs} />
            <p className="text-[0.75rem] text-muted-foreground">Fixed here, so nobody can change them from the TV.</p>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Refresh" htmlFor="wallboard-refresh">
              <Select id="wallboard-refresh" name="refresh" defaultValue={String(board?.refreshSeconds ?? 60)}>
                {REFRESH.map((s) => (
                  <option key={s} value={s}>
                    {refreshLabel(s)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Link works for" htmlFor="wallboard-expires">
              <Select id="wallboard-expires" name="expires" defaultValue={board ? "keep" : "never"}>
                {board && <option value="keep">{board.expiresAt ? "Keep the current end date" : "Keep: no end date"}</option>}
                <option value="never">No end date</option>
                {[1, 7, 30, 90, 365].map((d) => (
                  <option key={d} value={d}>
                    {d === 1 ? "1 day" : d === 365 ? "1 year" : `${d} days`}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          {error && !error.issues.name && !error.issues.tiles && !error.issues.team && (
            <p role="alert" className="text-[0.8rem] text-destructive">
              {error.message}
            </p>
          )}
          <DialogFooter className="-mx-5 -mb-5">
            <Button type="button" variant="outline" className={BUTTON} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className={BUTTON} disabled={busy || tiles.length === 0}>
              {board ? "Save wallboard" : "Make wallboard"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Shows a new link once, with a copy button. */
function LinkDialog({ link, onClose }: { link: { name: string; path: string } | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const url = link ? `${typeof window === "undefined" ? "" : window.location.origin}${link.path}` : "";
  return (
    <Dialog
      open={link !== null}
      onOpenChange={(o) => {
        if (!o) {
          setCopied(false);
          onClose();
        }
      }}
    >
      <DialogContent className="p-5 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>The link for &quot;{link?.name}&quot;</DialogTitle>
          <DialogDescription>Open it on the TV. Copy it now: it won&apos;t be shown again. Anyone with the link can see this board&apos;s numbers, so share it only with the screen.</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input readOnly value={url} aria-label="Wallboard link" className="font-mono text-[0.8rem]" onFocus={(e) => e.currentTarget.select()} />
          <Button
            type="button"
            variant="outline"
            className="h-11 shrink-0 sm:h-9"
            onClick={async () => {
              await navigator.clipboard.writeText(url);
              setCopied(true);
            }}
          >
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
        <DialogFooter className="-mx-5 -mb-5">
          <a href={link?.path} target="_blank" rel="noreferrer" className="inline-flex h-11 items-center rounded-lg px-3 text-sm text-muted-foreground underline-offset-3 hover:underline sm:h-8">
            Open it here
          </a>
          <Button type="button" className={BUTTON} onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
