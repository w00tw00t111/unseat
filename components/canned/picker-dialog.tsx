"use client";

// The canned responses picker: a modal over the ticket, so the agent never
// leaves it. Search at the top; filters on the left (favourites, recent,
// yours, each department, everyone); the list in the middle; on the right
// a preview filled in from this ticket, so a wrong value shows before it's
// inserted. Enter inserts at the cursor in the reply box.
//
// Keyboard: focus stays in the search box; ↑/↓ move through the list, Enter
// inserts, Esc closes. New and Edit open the save modal on top.

import { ExternalLink, Pencil, Plus, Star, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { setCannedFavoriteAction } from "@/app/(app)/canned-responses/actions";
import { PROSE_CLASSES } from "@/components/kb/prose";
import { Select } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  applyFilter,
  fitsMode,
  placeholderLabel,
  scopeLabel,
  searchResponses,
  teamsInList,
  type CannedResponseDto,
  type PickerFilter,
  type RenderResult,
} from "@/lib/canned/view";
import { cn } from "@/lib/utils";
import type { CannedState } from "./use-canned";

export function CannedPickerDialog({
  open,
  onOpenChange,
  mode,
  canned,
  onInsert,
  onNew,
  onEdit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What's being written: replies see reply responses, notes see note ones. */
  mode: "reply" | "note";
  canned: CannedState;
  onInsert: (response: CannedResponseDto) => void;
  onNew: () => void;
  onEdit: (response: CannedResponseDto) => void;
}) {
  const ids = useId();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<PickerFilter>("all");
  const [activeId, setActiveId] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const { load } = canned;

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const forMode = useMemo(() => (canned.list ?? []).filter((r) => fitsMode(r, mode)), [canned.list, mode]);
  const shown = useMemo(() => searchResponses(applyFilter(forMode, filter), query), [forMode, filter, query]);
  const active = shown.find((r) => r.id === activeId) ?? shown[0] ?? null;
  const departments = teamsInList(forMode);

  const filters: { value: PickerFilter; label: string; count: number }[] = [
    { value: "all", label: "All", count: forMode.length },
    { value: "favorites", label: "Favourites", count: applyFilter(forMode, "favorites").length },
    { value: "recent", label: "Recent", count: applyFilter(forMode, "recent").length },
    { value: "mine", label: "Mine", count: applyFilter(forMode, "mine").length },
    ...departments.map((d) => ({ value: `team:${d.id}` as PickerFilter, label: d.label, count: applyFilter(forMode, `team:${d.id}`).length })),
    { value: "everyone", label: "Everyone", count: applyFilter(forMode, "everyone").length },
  ];

  // Keep the highlighted row in view as the arrows move it.
  useEffect(() => {
    if (!active) return;
    listRef.current?.querySelector(`[data-id="${active.id}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const move = (step: number) => {
    if (shown.length === 0) return;
    const at = active ? shown.indexOf(active) : -1;
    setActiveId(shown[(at + step + shown.length) % shown.length].id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (active) onInsert(active);
    }
  };

  const toggleFavorite = async (response: CannedResponseDto) => {
    canned.upsert({ ...response, favorite: !response.favorite });
    const result = await setCannedFavoriteAction(response.id, !response.favorite);
    canned.upsert(result.ok ? result.value : response);
  };

  const empty = canned.list !== null && shown.length === 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(44rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl" data-testid="canned-picker">
        <DialogHeader className="gap-1 border-b px-4 pt-4 pb-3">
          <DialogTitle className="text-base">Canned responses</DialogTitle>
          <DialogDescription className="text-[0.8rem]">
            {mode === "note" ? "For internal notes." : "For replies."} Filled in from this ticket, inserted where your cursor is.
          </DialogDescription>
          <input
            type="search"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveId(null);
            }}
            onKeyDown={onKeyDown}
            placeholder="Search by title, shortcut or text"
            aria-label="Search canned responses"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${ids}-list`}
            aria-activedescendant={active ? `${ids}-${active.id}` : undefined}
            className="mt-2 h-11 w-full rounded-lg border border-input bg-card px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/25 sm:h-9 sm:text-sm"
          />
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)_minmax(0,1fr)] md:h-[26rem] md:grid-cols-[11rem_minmax(0,1fr)_minmax(0,1.15fr)] md:grid-rows-1">
          {/* Filters: a column on wide screens, a select on phones. */}
          <nav aria-label="Filter canned responses" className="border-b p-2 md:border-r md:border-b-0">
            <label htmlFor={`${ids}-filter`} className="sr-only">
              Show
            </label>
            <Select id={`${ids}-filter`} value={filter} onChange={(e) => setFilter(e.target.value as PickerFilter)} className="md:hidden">
              {filters.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label} ({f.count})
                </option>
              ))}
            </Select>
            <ul className="hidden md:grid md:gap-0.5">
              {filters.map((f) => (
                <li key={f.value}>
                  <button
                    type="button"
                    aria-pressed={filter === f.value}
                    onClick={() => {
                      setFilter(f.value);
                      setActiveId(null);
                    }}
                    className={cn(
                      "press flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-[0.8rem] outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      filter === f.value ? "bg-secondary font-medium text-foreground" : "text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary/60 [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
                    )}
                  >
                    <span className="truncate">{f.label}</span>
                    <span className="font-mono text-[0.7rem] tabular-nums">{f.count}</span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>

          {/* The list. */}
          <div className="min-h-0 overflow-y-auto border-b md:border-r md:border-b-0">
            {canned.list === null ? (
              <p className="p-4 text-[0.8rem] text-muted-foreground">{canned.error ?? "Loading…"}</p>
            ) : empty ? (
              <div className="grid gap-2 p-4 text-[0.8rem] text-muted-foreground">
                <p>{query ? `Nothing matches "${query}".` : forMode.length === 0 ? "No canned responses yet." : "Nothing here yet."}</p>
                <p>Save one from any reply with the bookmark button in its toolbar, or start one with New.</p>
              </div>
            ) : (
              <ul ref={listRef} id={`${ids}-list`} role="listbox" aria-label="Canned responses" className="p-1.5">
                {shown.map((r) => (
                  <li
                    key={r.id}
                    id={`${ids}-${r.id}`}
                    data-id={r.id}
                    role="option"
                    aria-selected={active?.id === r.id}
                    onClick={() => setActiveId(r.id)}
                    onDoubleClick={() => onInsert(r)}
                    className={cn(
                      "cursor-pointer rounded-md px-2.5 py-2",
                      active?.id === r.id ? "bg-link/10" : "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary/60",
                    )}
                  >
                    <div className="flex items-center gap-1.5">
                      {r.favorite && <Star aria-label="Favourite" className="size-3 shrink-0 fill-warning text-warning" />}
                      <span className="truncate text-[0.84rem] font-medium">{r.title}</span>
                      {r.shortcut && <span className="ml-auto shrink-0 font-mono text-[0.7rem] text-muted-foreground">/{r.shortcut}</span>}
                    </div>
                    <p className="mt-0.5 truncate text-[0.75rem] text-muted-foreground">
                      {scopeLabel(r)}
                      {r.category ? ` · ${r.category}` : ""} · {r.bodyText}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* The preview, filled in from this ticket. */}
          <div className="min-h-0 overflow-y-auto">{active ? <Preview key={active.id} response={active} canned={canned} /> : null}</div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3">
          <div className="flex flex-wrap items-center gap-1">
            <Button type="button" variant="ghost" className="press h-11 sm:h-8" onClick={onNew}>
              <Plus aria-hidden />
              New
            </Button>
            {active && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  className="press h-11 sm:h-8"
                  aria-pressed={active.favorite}
                  onClick={() => void toggleFavorite(active)}
                >
                  <Star aria-hidden className={cn(active.favorite && "fill-warning text-warning")} />
                  {active.favorite ? "Unstar" : "Star"}
                </Button>
                {active.canEdit && (
                  <Button type="button" variant="ghost" className="press h-11 sm:h-8" onClick={() => onEdit(active)}>
                    <Pencil aria-hidden />
                    Edit
                  </Button>
                )}
              </>
            )}
            <Link
              href="/canned-responses"
              target="_blank"
              className="press inline-flex h-11 items-center gap-1.5 rounded-lg px-2.5 text-[0.8rem] text-link outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8"
            >
              Manage all
              <ExternalLink aria-hidden className="size-3.5" />
              <span className="sr-only">(opens in a new tab)</span>
            </Link>
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" className="press h-11 sm:h-8" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="button" className="press h-11 sm:h-8" disabled={!active} onClick={() => active && onInsert(active)}>
              Insert
              <kbd className="hidden font-mono text-[0.68rem] opacity-70 sm:inline">↵</kbd>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** One response, filled in from the ticket. Missing values are called out, never silently blank. */
function Preview({ response, canned }: { response: CannedResponseDto; canned: CannedState }) {
  const [state, setState] = useState<{ result: RenderResult | null; error: string | null }>({ result: null, error: null });
  const { rendered } = canned;

  useEffect(() => {
    let live = true;
    rendered(response.id)
      .then((result) => live && setState({ result, error: null }))
      .catch((err: unknown) => live && setState({ result: null, error: err instanceof Error ? err.message : "Couldn't fill this in." }));
    return () => {
      live = false;
    };
  }, [rendered, response.id]);

  // {{cursor}} shows as a small caret: where the cursor lands after inserting.
  const html = state.result?.html.replace(/\{\{\s*cursor\s*\}\}/gi, '<span class="canned-cursor" aria-label="Your cursor goes here"></span>') ?? "";

  return (
    <div className="p-4" aria-live="polite">
      <p className="text-[0.72rem] font-medium tracking-wide text-muted-foreground uppercase">Preview for this ticket</p>
      <h3 className="mt-1 text-[0.9rem] font-medium">{response.title}</h3>
      {state.result && state.result.missing.length > 0 && (
        <p className="mt-2 flex items-start gap-1.5 rounded-md bg-warning-soft px-2.5 py-1.5 text-[0.75rem] text-foreground">
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
          <span>
            No value on this ticket for {state.result.missing.map(placeholderLabel).join(", ")}. It will be left blank, so check the text after inserting.
          </span>
        </p>
      )}
      {state.error ? (
        <p className="mt-3 text-[0.8rem] text-destructive">{state.error}</p>
      ) : state.result ? (
        <div className={cn(PROSE_CLASSES, "mt-2 text-[0.85rem] [&_p]:my-2")} dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <p className="mt-3 text-[0.8rem] text-muted-foreground">Filling in…</p>
      )}
    </div>
  );
}
