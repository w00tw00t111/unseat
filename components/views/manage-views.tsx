"use client";

// /tickets/views: arrange the saved views in your sidebar. Drag a view by
// its handle (or focus the handle and press the up and down arrow keys) to
// reorder, hide or show it, star the one Tickets opens first, and rename or
// delete the ones you may change. Hidden views stay listed here.
//
// Dragging follows the pointer exactly: the dragged row is moved with a
// transform written straight to it (no React render per move), and the rows
// it passes slide out of the way. On release the list takes its new order
// and the row settles into its slot.

import { Ellipsis, Eye, EyeOff, GripVertical, Star, TriangleAlert, Users } from "lucide-react";
import Link from "next/link";
import { useLayoutEffect, useRef, useState, useTransition } from "react";
import {
  copyViewAction,
  deleteViewAction,
  renameViewAction,
  reorderMyViewsAction,
  reorderTeamViewsAction,
  setDefaultViewAction,
  setViewHiddenAction,
  setViewVisibilityAction,
  type ViewActionResult,
} from "@/app/(app)/tickets/views/actions";
import { Input } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export type ManagedView = {
  id: string;
  name: string;
  shared: boolean;
  builtIn: boolean;
  createdByName: string | null;
  hidden: boolean;
  isDefault: boolean;
  archivedFields: string[];
  canEdit: boolean;
  canShare: boolean;
  /** Formatted ("999+"), or null when it isn't counted (hidden, or past the first 25). */
  count: string | null;
};

type Status = { tone: "success" | "error"; text: string } | null;
const BUTTON = "h-11 sm:h-8";
// The settle after a drop: short and decelerating, so the row lands rather than floats.
const SETTLE = "transform 180ms cubic-bezier(0.2, 0, 0, 1)";

/** Moves one item to a new index. */
function moved<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function ManageViews({ views, isAdmin }: { views: ManagedView[]; isAdmin: boolean }) {
  const [items, setItems] = useState(views);
  // New props after a change (the server re-renders) replace the local list.
  const [lastViews, setLastViews] = useState(views);
  if (views !== lastViews) {
    setLastViews(views);
    setItems(views);
  }
  const [status, setStatus] = useState<Status>(null);
  const [announce, setAnnounce] = useState("");
  const [renaming, setRenaming] = useState<ManagedView | null>(null);
  const [deleting, setDeleting] = useState<ManagedView | null>(null);
  const [, startTransition] = useTransition();

  const listRef = useRef<HTMLUListElement>(null);
  // Set when a row was dropped or moved by keyboard, for the layout effect below.
  const settle = useRef<{ id: string; offset: number; focus: boolean } | null>(null);
  const drag = useRef<{ from: number; to: number; startY: number; rects: DOMRect[]; rows: HTMLElement[]; dy: number } | null>(null);

  const run = (work: () => Promise<ViewActionResult>) =>
    startTransition(async () => {
      const result = await work();
      setStatus({ tone: result.ok ? "success" : "error", text: result.message });
    });

  // Each move saves straight away (Next runs a page's actions one at a time,
  // in order), so leaving the page right after a move never loses it.
  const saveOrder = (next: ManagedView[]) => run(() => reorderMyViewsAction(next.map((v) => v.id)));

  const commitMove = (from: number, to: number, offset: number, focus: boolean) => {
    if (from === to && offset === 0) return;
    const next = moved(items, from, to);
    settle.current = { id: items[from].id, offset, focus };
    setItems(next);
    if (from !== to) {
      setAnnounce(`Moved ${items[from].name} to position ${to + 1} of ${items.length}`);
      saveOrder(next);
    }
  };

  // After the new order is on screen: clear the slide-aside offsets without
  // animating (each row is now really where it was drawn), then let the
  // moved row settle the last few pixels into its slot.
  useLayoutEffect(() => {
    const s = settle.current;
    const list = listRef.current;
    if (!s || !list) return;
    settle.current = null;
    const rows = [...list.children] as HTMLElement[];
    for (const row of rows) {
      row.style.transition = "none";
      row.style.transform = "";
      delete row.dataset.dragging;
    }
    const row = rows.find((r) => r.dataset.id === s.id);
    if (row && s.offset !== 0 && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      row.style.transform = `translateY(${s.offset}px)`;
      void row.offsetHeight; // Apply the start position before animating from it.
      row.style.transition = SETTLE;
      row.style.transform = "";
    }
    requestAnimationFrame(() => rows.forEach((r) => r !== row && (r.style.transition = "")));
    if (s.focus) row?.querySelector<HTMLElement>("[data-handle]")?.focus();
  }, [items]);

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>, index: number) => {
    if (e.button !== 0 || !listRef.current) return;
    const rows = [...listRef.current.children] as HTMLElement[];
    drag.current = { from: index, to: index, startY: e.clientY, rects: rows.map((r) => r.getBoundingClientRect()), rows, dy: 0 };
    rows[index].dataset.dragging = "true";
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const { from, rects, rows } = d;
    const first = rects[0];
    const last = rects[rects.length - 1];
    const raw = e.clientY - d.startY;
    // Free within the list; past its ends it moves a fifth as far (it can't go further).
    const min = first.top - rects[from].top;
    const max = last.bottom - rects[from].bottom;
    const dy = raw < min ? min + (raw - min) * 0.2 : raw > max ? max + (raw - max) * 0.2 : raw;
    d.dy = dy;
    rows[from].style.transform = `translateY(${dy}px)`;

    // The slot under the dragged row's middle.
    const middle = rects[from].top + rects[from].height / 2 + dy;
    let to = 0;
    rects.forEach((r, i) => {
      if (i !== from && r.top + r.height / 2 < middle) to++;
    });
    if (to === d.to) return;
    d.to = to;
    const h = rects[from].height;
    rows.forEach((row, i) => {
      if (i === from) return;
      const shift = from < to && i > from && i <= to ? -h : from > to && i >= to && i < from ? h : 0;
      row.style.transform = shift ? `translateY(${shift}px)` : "";
    });
  };

  const onPointerUp = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    const { from, to, rects, dy } = d;
    // Where the dropped row's slot is, relative to where it started.
    const slot = to > from ? rects[to].bottom - rects[from].bottom : to < from ? rects[to].top - rects[from].top : 0;
    if (from === to) {
      // Back where it was: settle from wherever it was let go.
      settle.current = { id: items[from].id, offset: dy, focus: false };
      setItems([...items]);
      return;
    }
    commitMove(from, to, dy - slot, false);
  };

  const onHandleKey = (e: React.KeyboardEvent, index: number) => {
    const to = e.key === "ArrowUp" ? index - 1 : e.key === "ArrowDown" ? index + 1 : null;
    if (to === null || to < 0 || to >= items.length) return;
    e.preventDefault();
    commitMove(index, to, 0, true);
  };

  const shared = items.filter((v) => v.shared);
  const hiddenCount = items.filter((v) => v.hidden).length;

  return (
    <>
      <p role="status" aria-live="polite" className={cn("mt-3 min-h-5 text-[0.82rem]", status?.tone === "error" ? "text-destructive" : "text-muted-foreground")}>
        {status?.text}
      </p>
      <p aria-live="assertive" className="sr-only">
        {announce}
      </p>

      <ul ref={listRef} aria-label="Your views" className="mt-1 overflow-hidden rounded-xl border bg-card">
        {items.map((v, index) => (
          <li
            key={v.id}
            data-id={v.id}
            className={cn(
              "relative flex items-center gap-2 border-b bg-card py-2 pr-2 pl-1 last:border-b-0 sm:gap-3 sm:pr-3",
              "transition-transform duration-200 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
              // The row in hand rides above the others, with no transition so it stays under the pointer.
              "data-dragging:z-10 data-dragging:shadow-lg data-dragging:ring-1 data-dragging:ring-border data-dragging:transition-none",
            )}
          >
            <button
              type="button"
              data-handle
              aria-label={`Reorder ${v.name}. Use the up and down arrow keys.`}
              onPointerDown={(e) => onPointerDown(e, index)}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onKeyDown={(e) => onHandleKey(e, index)}
              className="grid size-11 shrink-0 cursor-grab touch-none place-items-center rounded-md text-muted-foreground outline-none select-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing sm:size-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
            >
              <GripVertical aria-hidden className="size-4" />
            </button>

            <div className={cn("min-w-0 flex-1", v.hidden && "opacity-60")}>
              <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                <Link href={`/tickets?view=${v.id}`} className="min-w-0 break-words text-[0.88rem] font-medium underline-offset-2 sm:truncate outline-none hover:underline focus-visible:underline">
                  {v.name}
                </Link>
                {v.shared && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-secondary px-1.5 py-0.5 text-[0.7rem] text-muted-foreground">
                    <Users aria-hidden className="size-3" />
                    Shared
                  </span>
                )}
                {v.hidden && <span className="text-[0.75rem] text-muted-foreground">Hidden</span>}
              </p>
              <p className="mt-0.5 text-[0.75rem] text-muted-foreground sm:truncate">
                {v.builtIn ? "Built in" : v.shared ? `Shared by ${v.createdByName ?? "a former colleague"}` : "Only you"}
                {v.count !== null && ` · ${v.count} tickets`}
              </p>
              {v.archivedFields.length > 0 && (
                <p className="mt-1 flex items-start gap-1.5 text-[0.75rem] text-warning">
                  <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
                  Uses {v.archivedFields.join(", ")}, which {v.archivedFields.length === 1 ? "was" : "were"} archived.
                </p>
              )}
            </div>

            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-pressed={v.isDefault}
              aria-label={v.isDefault ? `${v.name} opens first. Stop opening it first` : `Open ${v.name} first`}
              title={v.isDefault ? "Tickets opens this view first" : "Open this view first"}
              disabled={v.hidden}
              onClick={() => {
                setItems((list) => list.map((x) => ({ ...x, isDefault: x.id === v.id ? !v.isDefault : false })));
                run(() => setDefaultViewAction(v.id, !v.isDefault));
              }}
              className="press size-11 sm:size-8"
            >
              <Star aria-hidden className={cn("size-4 transition-colors", v.isDefault ? "fill-warning text-warning" : "text-muted-foreground")} />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-pressed={v.hidden}
              aria-label={v.hidden ? `Show ${v.name} in your sidebar` : `Hide ${v.name} from your sidebar`}
              title={v.hidden ? "Show in your sidebar" : "Hide from your sidebar"}
              onClick={() => {
                setItems((list) => list.map((x) => (x.id === v.id ? { ...x, hidden: !v.hidden, isDefault: v.hidden ? x.isDefault : false } : x)));
                run(() => setViewHiddenAction(v.id, !v.hidden));
              }}
              className="press size-11 sm:size-8"
            >
              {v.hidden ? <EyeOff aria-hidden className="size-4 text-muted-foreground" /> : <Eye aria-hidden className="size-4 text-muted-foreground" />}
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon" className="press size-11 sm:size-8" aria-label={`More for ${v.name}`} />}>
                <Ellipsis aria-hidden />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem render={<Link href={`/tickets?view=${v.id}`} />}>Open</DropdownMenuItem>
                {v.canEdit && <DropdownMenuItem onClick={() => setRenaming(v)}>Rename</DropdownMenuItem>}
                {v.shared && <DropdownMenuItem onClick={() => run(() => copyViewAction(v.id))}>Save as my view</DropdownMenuItem>}
                {v.canShare && !v.shared && <DropdownMenuItem onClick={() => run(() => setViewVisibilityAction(v.id, "shared"))}>Share with everyone</DropdownMenuItem>}
                {v.canShare && v.shared && !v.builtIn && <DropdownMenuItem onClick={() => run(() => setViewVisibilityAction(v.id, "private"))}>Make private to {v.createdByName ?? "its creator"}</DropdownMenuItem>}
                {v.canEdit && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onClick={() => setDeleting(v)}>
                      Delete
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </li>
        ))}
      </ul>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-[0.78rem] text-muted-foreground">
        <p>
          {items.length === 1 ? "1 view" : `${items.length} views`}
          {hiddenCount > 0 && `, ${hiddenCount} hidden from your sidebar`}. Your order and choices are yours alone.
        </p>
        {isAdmin && shared.length > 1 && (
          <Button type="button" variant="outline" className={cn("press", BUTTON)} onClick={() => run(() => reorderTeamViewsAction(shared.map((v) => v.id)))}>
            Use this order for everyone
          </Button>
        )}
      </div>

      <RenameDialog view={renaming} onClose={() => setRenaming(null)} onDone={(r) => setStatus({ tone: r.ok ? "success" : "error", text: r.message })} />
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent className="p-5">
          <DialogHeader>
            <DialogTitle>Delete &quot;{deleting?.name}&quot;?</DialogTitle>
            <DialogDescription>
              {deleting?.shared ? "It disappears from everyone's sidebar. Tickets aren't changed." : "It disappears from your sidebar. Tickets aren't changed."} This can&apos;t be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="-mx-5 -mb-5">
            <Button type="button" variant="outline" className={BUTTON} onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              className={BUTTON}
              onClick={() => {
                const id = deleting!.id;
                setDeleting(null);
                setItems((list) => list.filter((x) => x.id !== id));
                run(() => deleteViewAction(id));
              }}
            >
              Delete view
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function RenameDialog({ view, onClose, onDone }: { view: ManagedView | null; onClose: () => void; onDone: (r: ViewActionResult) => void }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open={view !== null}
      onOpenChange={(open) => {
        if (!open) {
          setError(null);
          onClose();
        }
      }}
    >
      <DialogContent className="p-5">
        <form
          action={(form) =>
            startTransition(async () => {
              const result = await renameViewAction(view!.id, String(form.get("name") ?? ""));
              if (!result.ok) return setError(result.message);
              setError(null);
              onDone(result);
              onClose();
            })
          }
          className="grid gap-4"
        >
          <DialogHeader>
            <DialogTitle>Rename &quot;{view?.name}&quot;</DialogTitle>
            {view?.shared && <DialogDescription>Everyone sees the new name.</DialogDescription>}
          </DialogHeader>
          <div className="grid gap-1.5">
            <label htmlFor="view-name" className="text-[0.82rem]">
              Name
            </label>
            <Input id="view-name" name="name" defaultValue={view?.name} required maxLength={120} autoFocus aria-invalid={error ? true : undefined} aria-describedby={error ? "view-name-error" : undefined} />
            {error && (
              <p id="view-name-error" className="text-[0.8rem] text-destructive">
                {error}
              </p>
            )}
          </div>
          <DialogFooter className="-mx-5 -mb-5">
            <Button type="button" variant="outline" className={BUTTON} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className={BUTTON} disabled={pending}>
              Save name
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
