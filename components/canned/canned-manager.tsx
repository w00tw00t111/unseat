"use client";

// The /canned-responses list: search and filters, and for each response its
// scope, shortcut and use. What each person may do follows canEdit from the
// service: their own personal responses for everyone; shared ones for
// admins. Agents suggest a personal response for sharing; admins share a copy.

import { Archive, ArchiveRestore, Pencil, Plus, Search, Send, Share2, Star, Undo2 } from "lucide-react";
import { useId, useMemo, useState, useTransition } from "react";
import {
  setCannedArchivedAction,
  setCannedFavoriteAction,
  shareCannedAction,
  suggestCannedAction,
  type CannedResult,
} from "@/app/(app)/canned-responses/actions";
import { FormMessage, Input, Label, Select } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { categoriesInList, scopeLabel, searchResponses, teamsInList, type CannedResponseDto } from "@/lib/canned/view";
import { cn } from "@/lib/utils";
import { CannedEditorDialog, type CannedEditorTarget } from "./editor-dialog";

type Filter = "all" | "mine" | "everyone" | "suggested" | "unused" | "archived" | `team:${string}`;

const UNUSED_DAYS = 90;

function matchesFilter(r: CannedResponseDto, filter: Filter, now: number): boolean {
  if (filter === "archived") return r.archived;
  if (r.archived) return false;
  if (filter === "all") return true;
  if (filter === "mine") return r.mine;
  if (filter === "everyone") return r.scope === "everyone";
  if (filter === "suggested") return r.suggested;
  if (filter === "unused") return !r.lastUsedAt || now - Date.parse(r.lastUsedAt) > UNUSED_DAYS * 86_400_000;
  return r.scope === "team" && r.teamId === filter.slice("team:".length);
}

function lastUsed(iso: string | null): string {
  if (!iso) return "Never used";
  return `Last used ${new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" })}`;
}

export function CannedManager({ initial, isAdmin, departments }: { initial: CannedResponseDto[]; isAdmin: boolean; departments: { id: string; label: string }[] }) {
  const ids = useId();
  const [list, setList] = useState(initial);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [editorTarget, setEditorTarget] = useState<CannedEditorTarget | null>(null);
  const [sharing, setSharing] = useState<CannedResponseDto | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  // Read once per render for "unused in 90 days"; the page is reloaded often enough.
  const [now] = useState(() => Date.now());

  const upsert = (response: CannedResponseDto) => setList((current) => [...current.filter((r) => r.id !== response.id), response]);
  const shown = useMemo(() => searchResponses(list.filter((r) => matchesFilter(r, filter, now)), query), [list, filter, query, now]);

  const run = (work: () => Promise<CannedResult<CannedResponseDto>>) =>
    start(async () => {
      const result = await work();
      if (result.ok) upsert(result.value);
      if (result.message) setMessage({ ok: result.ok, text: result.message });
    });

  const count = (f: Filter) => list.filter((r) => matchesFilter(r, f, now)).length;
  const filters: { value: Filter; label: string }[] = [
    { value: "all", label: "All active" },
    { value: "mine", label: "Mine" },
    { value: "everyone", label: "Everyone" },
    ...teamsInList(list).map((d) => ({ value: `team:${d.id}` as Filter, label: d.label })),
    ...(isAdmin ? [{ value: "suggested" as Filter, label: "Suggested for sharing" }] : []),
    { value: "unused", label: `Unused in ${UNUSED_DAYS} days` },
    { value: "archived", label: "Archived" },
  ];

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl">Canned responses</h1>
          <p className="mt-1 max-w-prose text-[0.85rem] text-muted-foreground">
            Saved replies you insert from the reply box: the canned responses button, Ctrl+/, or / and a shortcut.{" "}
            {isAdmin ? "You manage the shared ones; personal ones belong to the people who saved them." : "Admins manage shared ones; yours are private to you."}
          </p>
        </div>
        <Button type="button" className="press h-11 sm:h-9" onClick={() => setEditorTarget({ kind: "new" })}>
          <Plus aria-hidden />
          New response
        </Button>
      </div>

      <div className="mt-5 flex flex-col gap-2 sm:flex-row">
        <label htmlFor={`${ids}-q`} className="sr-only">
          Search canned responses
        </label>
        <div className="relative flex-1">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input id={`${ids}-q`} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by title, shortcut or text" className="pl-9" />
        </div>
        <label htmlFor={`${ids}-filter`} className="sr-only">
          Show
        </label>
        <Select id={`${ids}-filter`} value={filter} onChange={(e) => setFilter(e.target.value as Filter)} className="sm:w-60">
          {filters.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label} ({count(f.value)})
            </option>
          ))}
        </Select>
      </div>

      <p role="status" aria-live="polite" className={cn("mt-3 min-h-5 text-[0.8rem]", message?.ok === false ? "text-destructive" : "text-muted-foreground")}>
        {message?.text}
      </p>

      {shown.length === 0 ? (
        <div className="mt-2 rounded-xl border border-dashed p-8 text-center text-[0.85rem] text-muted-foreground">
          {list.length === 0 ? "No canned responses yet. Save one from any reply, or start one here." : "Nothing matches."}
        </div>
      ) : (
        <ul className="mt-2 divide-y rounded-xl border bg-card" aria-label="Canned responses">
          {shown.map((r) => (
            <li key={r.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium">{r.title}</span>
                  {r.shortcut && <span className="font-mono text-[0.75rem] text-muted-foreground">/{r.shortcut}</span>}
                  <span className="rounded-md bg-secondary px-1.5 py-0.5 text-[0.7rem] text-muted-foreground">{scopeLabel(r)}</span>
                  {r.useFor !== "both" && <span className="rounded-md bg-secondary px-1.5 py-0.5 text-[0.7rem] text-muted-foreground">{r.useFor === "note" ? "Notes only" : "Replies only"}</span>}
                  {r.suggested && (
                    <span className="rounded-md bg-link/10 px-1.5 py-0.5 text-[0.7rem] text-link">{r.mine ? "Suggested to admins" : `Suggested by ${r.ownerName ?? "an agent"}`}</span>
                  )}
                  {r.archived && <span className="rounded-md bg-secondary px-1.5 py-0.5 text-[0.7rem] text-muted-foreground">Archived</span>}
                </div>
                <p className="mt-0.5 line-clamp-2 text-[0.8rem] text-muted-foreground">{r.bodyText}</p>
                <p className="mt-1 text-[0.72rem] text-muted-foreground">
                  {r.category ? `${r.category} · ` : ""}
                  {r.useCount} {r.useCount === 1 ? "use" : "uses"} · {lastUsed(r.lastUsedAt)}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1">
                {!r.archived && !(r.suggested && !r.mine) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="press size-11 sm:size-8"
                    aria-label={r.favorite ? `Unstar "${r.title}"` : `Star "${r.title}"`}
                    aria-pressed={r.favorite}
                    disabled={pending}
                    onClick={() => run(() => setCannedFavoriteAction(r.id, !r.favorite))}
                  >
                    <Star aria-hidden className={cn(r.favorite && "fill-warning text-warning")} />
                  </Button>
                )}
                {r.canEdit && !r.archived && (
                  <Button type="button" variant="ghost" className="press h-11 sm:h-8" onClick={() => setEditorTarget({ kind: "edit", response: r })}>
                    <Pencil aria-hidden />
                    Edit
                  </Button>
                )}
                {r.mine && !r.archived && !isAdmin && (
                  <Button type="button" variant="ghost" className="press h-11 sm:h-8" disabled={pending} onClick={() => run(() => suggestCannedAction(r.id, !r.suggested))}>
                    {r.suggested ? <Undo2 aria-hidden /> : <Send aria-hidden />}
                    {r.suggested ? "Withdraw suggestion" : "Suggest for sharing"}
                  </Button>
                )}
                {isAdmin && !r.archived && (r.mine || r.suggested) && (
                  <Button type="button" variant="ghost" className="press h-11 sm:h-8" onClick={() => setSharing(r)}>
                    <Share2 aria-hidden />
                    Share a copy
                  </Button>
                )}
                {r.canEdit && (
                  <Button type="button" variant="ghost" className="press h-11 sm:h-8" disabled={pending} onClick={() => run(() => setCannedArchivedAction(r.id, !r.archived))}>
                    {r.archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
                    {r.archived ? "Restore" : "Archive"}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <CannedEditorDialog
        target={editorTarget}
        onClose={() => setEditorTarget(null)}
        context={{ isAdmin, departments, categories: categoriesInList(list) }}
        onSaved={(response, text) => {
          upsert(response);
          setMessage({ ok: true, text });
        }}
      />
      <ShareDialog
        response={sharing}
        departments={departments}
        onClose={() => setSharing(null)}
        onShared={(response, text) => {
          upsert(response);
          // The suggestion is done once shared.
          setList((current) => current.map((r) => (r.id === sharing?.id ? { ...r, suggested: false } : r)));
          setMessage({ ok: true, text });
        }}
      />
    </>
  );
}

/** Admins: copy a response to everyone or one department. The original stays as it was. */
function ShareDialog({
  response,
  departments,
  onClose,
  onShared,
}: {
  response: CannedResponseDto | null;
  departments: { id: string; label: string }[];
  onClose: () => void;
  onShared: (response: CannedResponseDto, message: string) => void;
}) {
  const ids = useId();
  const [target, setTarget] = useState("everyone");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const share = () =>
    start(async () => {
      if (!response) return;
      const result = await shareCannedAction(response.id, target === "everyone" ? "everyone" : "team", target === "everyone" ? null : target);
      if (result.ok) {
        onShared(result.value, result.message);
        onClose();
      } else setError(result.message);
    });

  return (
    <Dialog open={response !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="p-5 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-lg">Share &ldquo;{response?.title}&rdquo;</DialogTitle>
          <DialogDescription>
            A copy goes to the people you pick. {response && !response.mine ? `${response.ownerName ?? "Its owner"} keeps their personal one.` : "Your personal one stays as it is."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            share();
          }}
        >
          {error && <FormMessage tone="error">{error}</FormMessage>}
          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-to`}>Share with</Label>
            <Select id={`${ids}-to`} value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="everyone">Everyone</option>
              {departments.length > 0 && (
                <optgroup label="One department (and the ones below it)">
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label}
                    </option>
                  ))}
                </optgroup>
              )}
            </Select>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" className="press h-11 sm:h-9" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="press h-11 sm:h-9" disabled={pending}>
              {pending ? "Sharing…" : "Share a copy"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
