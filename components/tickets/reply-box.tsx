"use client";

// Reply to the requester, or add an internal note. The box is a rich editor
// (bold, lists, links, pictures, files); the AI's draft (if any) is loaded
// into it for the agent to check and send. Next to the send button, a status
// select can mark the ticket Pending or Resolved in the same click (sent
// first, then the status change, each with its own event).
//
// "Improve reply" (shown when AI is connected) asks the AI to polish the
// text in the box and replaces it; Undo puts the agent's own words back.
// Pictures and files are left as they are.
//
// Keyboard: r and n (see shortcuts.tsx) switch mode and focus the box with no
// animation; Ctrl/Cmd+Enter sends.
//
// Presence (presence.tsx): while the agent types, the box tells teammates
// they are writing. If someone else wrote on the ticket after this page
// loaded, a bar says so and Send asks before emailing the requester.
//
// Canned responses (components/canned): the toolbar button, Ctrl/Cmd+/ or
// c open the picker; typing "/" shows a quick list under the cursor; the
// toolbar's "Save as canned response" turns the draft into one. All of it in modals, so the
// agent never leaves the ticket.

import { Lock, PenLine, RefreshCw, Send, Sparkles, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { improveReplyAction, sendAction, type SendInput } from "@/app/(app)/tickets/[number]/actions";
import { CannedEditorDialog, type CannedEditorTarget } from "@/components/canned/editor-dialog";
import { CannedPickerDialog } from "@/components/canned/picker-dialog";
import { SlashMenu, slashMatches } from "@/components/canned/slash-menu";
import { useCanned } from "@/components/canned/use-canned";
import { RichReply, type RichReplyHandle, type RichReplyValue, type SlashKey, type SlashState } from "@/components/editor/rich-reply";
import { categoriesInList, fitsMode, markCursor, placeholderLabel, type CannedResponseDto } from "@/lib/canned/view";
import { Select } from "@/components/shell/form-controls";
import { formatBytes, MAX_MESSAGE_BYTES } from "@/lib/attachments/rules";
import type { UploadMode } from "@/lib/services/attachments";
import { composerState, newerText, writingAlongside, WRITING_IDLE_MS } from "@/lib/tickets/presence-view";
import { cn } from "@/lib/utils";
import { AiBadge } from "./chips";
import { usePresence } from "./presence";

export type ComposeMode = SendInput["mode"];

const GHOST =
  "press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium text-link outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-link/10";

/** Other components ask the reply box to open in a mode with this event. */
export const COMPOSE_EVENT = "ticket:compose";
/** The c shortcut opens the canned responses picker with this event. */
export const CANNED_EVENT = "ticket:canned";

const EMPTY: RichReplyValue = { bodyHtml: "", bodyText: "", attachmentIds: [], uploading: false, totalBytes: 0 };

export function ReplyBox({
  number,
  requesterName,
  draft,
  aiConnected,
  uploadMode,
  notesOnly = false,
  canned: cannedContext,
}: {
  number: number;
  requesterName: string;
  draft: { messageId: string; bodyText: string } | null;
  aiConnected: boolean;
  /** Where files go on this install; "none" hides the picture and attach buttons. */
  uploadMode: UploadMode;
  /** Runbook task tickets: internal notes only, never an email to anyone. */
  notesOnly?: boolean;
  /** For saving canned responses: admins pick a scope from these departments. */
  canned: { isAdmin: boolean; departments: { id: string; label: string }[] };
}) {
  const [mode, setMode] = useState<ComposeMode>(notesOnly ? "note" : "reply");
  const [value, setValue] = useState<RichReplyValue>(EMPTY);
  const [usingDraft, setUsingDraft] = useState(Boolean(draft));
  const [nextStatus, setNextStatus] = useState<SendInput["status"]>("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const [improving, startImprove] = useTransition();
  /** The agent's HTML before the AI rewrote it, for Undo. */
  const [beforeImprove, setBeforeImprove] = useState<string | null>(null);
  /** The improved HTML as first loaded; once the agent changes it, Undo would lose their edits. */
  const improvedHtml = useRef<string | null>(null);
  const editor = useRef<RichReplyHandle>(null);
  const box = useRef<HTMLElement>(null);
  const router = useRouter();
  const presence = usePresence();
  /** When the agent last typed in the box (not the AI draft loading into it). */
  const [lastTyped, setLastTyped] = useState<number | null>(null);
  /** Send was pressed after someone else wrote: waiting for "Send anyway". */
  const [checking, setChecking] = useState(false);
  /** Re-reads "still writing?" once the last keystroke is a minute old. */
  const [idleTick, setIdleTick] = useState(0);
  const canned = useCanned(number);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [editorTarget, setEditorTarget] = useState<CannedEditorTarget | null>(null);
  /** The editor was opened from the picker: go back to it afterwards. */
  const backToPicker = useRef(false);
  const [slash, setSlash] = useState<SlashState | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  /** Esc closed the "/" list for the slash at this position. */
  const [slashDismissed, setSlashDismissed] = useState<number | null>(null);

  useEffect(() => {
    const onCompose = (event: Event) => {
      const wanted = (event as CustomEvent<{ mode: ComposeMode }>).detail.mode;
      setMode(notesOnly ? "note" : wanted);
      editor.current?.focus();
    };
    window.addEventListener(COMPOSE_EVENT, onCompose);
    return () => window.removeEventListener(COMPOSE_EVENT, onCompose);
  }, [notesOnly]);

  useEffect(() => {
    const onCanned = () => setPickerOpen(true);
    window.addEventListener(CANNED_EVENT, onCanned);
    return () => window.removeEventListener(CANNED_EVENT, onCanned);
  }, []);

  const hasContent = Boolean(value.bodyText.trim() || value.attachmentIds.length || /<img\s/i.test(value.bodyHtml));
  const tooBig = value.totalBytes > MAX_MESSAGE_BYTES;
  const canSend = hasContent && !value.uploading && !tooBig && !pending;

  // Tell teammates whether this agent is writing. setMine only beats when
  // the state actually changes, so typing doesn't send a request per key.
  const setMine = presence?.setMine;
  useEffect(() => {
    if (!setMine) return;
    const state = composerState(mode, hasContent, lastTyped, Date.now());
    setMine(state);
    if (state === "viewing" || lastTyped === null) return;
    const idle = setTimeout(() => setIdleTick((n) => n + 1), Math.max(0, lastTyped + WRITING_IDLE_MS - Date.now()) + 50);
    return () => clearTimeout(idle);
  }, [setMine, mode, hasContent, lastTyped, idleTick]);
  // Leaving the ticket page (or a merge hiding the box) stops "writing".
  useEffect(() => () => setMine?.("viewing"), [setMine]);

  const newer = presence?.newer ?? null;
  const alongside = presence ? writingAlongside(presence.others, presence.mine) : null;
  // Only a reply goes to the requester, so only a reply is checked.
  const mustCheck = Boolean(newer) && mode === "reply";
  const showNewer = () => {
    setChecking(false);
    router.refresh();
  };

  const onChange = (next: RichReplyValue) => {
    setValue(next);
    // Typing, pasting or attaching counts; the AI draft loading at start doesn't.
    if (box.current?.contains(document.activeElement)) setLastTyped(Date.now());
    // Once the agent empties the box, what they write next is theirs, not the AI's draft.
    if (usingDraft && !next.bodyText.trim() && !/<img\s/i.test(next.bodyHtml)) setUsingDraft(false);
    if (beforeImprove !== null) {
      if (improvedHtml.current === null) improvedHtml.current = next.bodyHtml;
      else if (next.bodyHtml !== improvedHtml.current) setBeforeImprove(null);
    }
  };

  const send = (confirmed = false) => {
    if (!canSend) return;
    if (mustCheck && !confirmed) {
      setChecking(true);
      return;
    }
    setChecking(false);
    const input: SendInput = {
      mode,
      bodyHtml: value.bodyHtml,
      attachmentIds: value.attachmentIds,
      status: nextStatus,
    };
    start(async () => {
      const outcome = await sendAction(number, input);
      setResult({ ok: outcome.ok, text: outcome.message });
      // Clear the box once the message itself was saved, even if the status change failed.
      if (outcome.ok || outcome.message.includes("but the status")) {
        editor.current?.clear();
        setLastTyped(null);
        setUsingDraft(false);
        setNextStatus("");
        setBeforeImprove(null);
      }
    });
  };

  const improve = () => {
    const original = value.bodyText;
    const originalHtml = value.bodyHtml;
    if (!original.trim() || improving) return;
    startImprove(async () => {
      const outcome = await improveReplyAction(number, original);
      if (outcome.ok) {
        improvedHtml.current = null;
        setBeforeImprove(originalHtml);
        editor.current?.setMarkdown(outcome.text);
        setResult({ ok: true, text: "Reply improved. Check it before sending." });
      } else setResult({ ok: false, text: outcome.message });
    });
  };

  const undoImprove = () => {
    if (beforeImprove === null) return;
    editor.current?.setHtml(beforeImprove);
    setBeforeImprove(null);
    setResult({ ok: true, text: "Your original text is back." });
  };

  // ----- Canned responses -----

  const forMode = (canned.list ?? []).filter((r) => fitsMode(r, mode));
  const slashOpen = slash !== null && slash.from !== slashDismissed;
  const matches = slashOpen ? slashMatches(forMode, slash.query) : [];

  /** Fills the response in from this ticket and puts it in at the cursor (or over the typed "/shortcut"). */
  const insertCanned = (response: CannedResponseDto, range?: { from: number; to: number }) => {
    setPickerOpen(false);
    setSlash(null);
    canned
      .rendered(response.id)
      .then(({ html, missing }) => {
        editor.current?.insertHtml(markCursor(html), range);
        canned.recordUse(response.id);
        setLastTyped(Date.now());
        setResult(
          missing.length
            ? { ok: false, text: `Inserted "${response.title}". This ticket has no value for ${missing.map(placeholderLabel).join(", ")}: check the text.` }
            : { ok: true, text: `Inserted "${response.title}".` },
        );
      })
      .catch((err: unknown) => setResult({ ok: false, text: err instanceof Error ? err.message : "Couldn't insert that response." }));
  };

  const onSlash = (next: SlashState | null) => {
    setSlash(next);
    if (!next) return;
    canned.load();
    if (next.query !== slash?.query) setSlashIndex(0);
  };

  /** Keys the editor hands over while the "/" list is open. */
  const onSlashKey = (key: SlashKey): boolean => {
    if (!slashOpen || !slash) return false;
    if (key === "Escape") {
      setSlashDismissed(slash.from);
      return true;
    }
    if (matches.length === 0) return false;
    if (key === "ArrowDown" || key === "ArrowUp") {
      setSlashIndex((i) => (i + (key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
      return true;
    }
    insertCanned(matches[Math.min(slashIndex, matches.length - 1)], { from: slash.from, to: slash.to });
    return true;
  };

  const openEditor = (target: CannedEditorTarget, fromPicker: boolean) => {
    backToPicker.current = fromPicker;
    if (fromPicker) setPickerOpen(false);
    setEditorTarget(target);
  };
  const closeEditor = () => {
    setEditorTarget(null);
    if (backToPicker.current) setPickerOpen(true);
    backToPicker.current = false;
  };

  const note = mode === "note";
  const segment = (active: boolean) =>
    cn(
      "press inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-md px-3 text-[0.82rem] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8 sm:flex-none",
      active ? "bg-card text-foreground shadow-xs" : "text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
    );

  const status = pending
    ? note
      ? "Adding note…"
      : "Sending…"
    : improving
      ? "Improving your reply…"
      : value.uploading
        ? "Uploading files…"
        : tooBig
          ? `These files add up to ${formatBytes(value.totalBytes)}. One message can carry up to ${formatBytes(MAX_MESSAGE_BYTES)}.`
          : result?.text;

  return (
    <section ref={box} aria-label="Write a reply" className={cn("rounded-xl border p-3 sm:p-4", note ? "border-warning/30 bg-warning-soft/50" : "bg-card")}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          {notesOnly ? (
            <p className="flex items-center gap-1.5 text-[0.82rem] font-medium">
              <Lock aria-hidden className="size-3.5" />
              Internal note
              <span className="font-normal text-muted-foreground">· Runbook tasks take notes only. Nothing here is emailed.</span>
            </p>
          ) : (
            <div role="group" aria-label="Message type" className="flex w-full rounded-lg bg-secondary p-0.5 sm:w-auto">
              <button type="button" aria-pressed={!note} className={segment(!note)} onClick={() => setMode("reply")}>
                Reply
                <kbd className="hidden font-mono text-[0.68rem] text-muted-foreground sm:inline">R</kbd>
              </button>
              <button type="button" aria-pressed={note} className={segment(note)} onClick={() => setMode("note")}>
                <Lock aria-hidden className="size-3.5" />
                Internal note
                <kbd className="hidden font-mono text-[0.68rem] text-muted-foreground sm:inline">N</kbd>
              </button>
            </div>
          )}
          {usingDraft && !note && (
            <p className="flex items-center gap-1.5 text-[0.78rem] text-muted-foreground">
              <AiBadge />
              Draft loaded. Check it before sending.
            </p>
          )}
        </div>

        {newer && presence && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-[0.8rem]">
            <p className="flex items-center gap-1.5 text-foreground">
              <RefreshCw aria-hidden className="size-3.5 shrink-0 text-warning" />
              <span>
                {newerText(newer, presence.now)}
                <span className="text-muted-foreground">, after you opened this ticket.</span>
              </span>
            </p>
            <button type="button" onClick={showNewer} className={GHOST}>
              Show it
            </button>
          </div>
        )}

        <RichReply
          ref={editor}
          id="reply-body"
          ticketNumber={number}
          uploadMode={uploadMode}
          label={note ? "Internal note, only agents see it" : `Reply to ${requesterName}`}
          placeholder={note ? "Only agents see notes. They're never emailed." : `Write to ${requesterName}…`}
          initialMarkdown={draft?.bodyText}
          // Read-only while the AI rewrites it, so typing isn't lost when the new text lands.
          readOnly={improving}
          onChange={onChange}
          onSubmit={() => send()}
          onCannedRequest={() => setPickerOpen(true)}
          onSaveCanned={value.bodyText.trim() ? () => openEditor({ kind: "new", bodyHtml: value.bodyHtml, useFor: note ? "note" : "both" }, false) : null}
          onSlash={onSlash}
          onSlashKey={onSlashKey}
          className="mt-3"
        />
        {slashOpen && slash && (
          <SlashMenu
            slash={slash}
            matches={matches}
            loading={canned.list === null}
            activeIndex={Math.min(slashIndex, Math.max(0, matches.length - 1))}
            onHover={setSlashIndex}
            onPick={(r) => insertCanned(r, { from: slash.from, to: slash.to })}
          />
        )}

        {alongside && (
          <p className="mt-2 flex items-center gap-1.5 text-[0.78rem] font-medium text-warning">
            <PenLine aria-hidden className="size-3.5" />
            {alongside}
          </p>
        )}

        {checking && mustCheck && newer && presence && (
          <div role="alert" className="mt-3 flex flex-col gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-[0.8rem] sm:flex-row sm:items-center sm:justify-between">
            <p>
              {newer.authorName} wrote after you opened this ticket. Send your reply anyway?
            </p>
            <div className="flex shrink-0 gap-2 whitespace-nowrap">
              <button type="button" onClick={showNewer} className={GHOST}>
                Show it first
              </button>
              <button
                type="button"
                onClick={() => send(true)}
                className="press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border bg-card px-3 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary"
              >
                <Send aria-hidden className="size-4" />
                Send anyway
              </button>
            </div>
          </div>
        )}

        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p
            role="status"
            aria-live="polite"
            className={cn("text-[0.78rem]", result?.ok === false || (tooBig && !pending) ? "text-destructive" : "text-muted-foreground")}
          >
            {status}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            {aiConnected && !note && (beforeImprove !== null ? (
              <button type="button" onClick={undoImprove} className={GHOST}>
                <Undo2 aria-hidden className="size-4" />
                Undo improvement
              </button>
            ) : (
              <button type="button" onClick={improve} disabled={improving || pending || !value.bodyText.trim()} className={GHOST}>
                <Sparkles aria-hidden className="size-4" />
                Improve reply
              </button>
            ))}
            <label htmlFor="reply-status" className="sr-only">
              Status after sending
            </label>
            <Select id="reply-status" value={nextStatus} onChange={(e) => setNextStatus(e.target.value as SendInput["status"])} className="sm:w-44">
              <option value="">Keep status</option>
              <option value="pending">Set to pending</option>
              <option value="resolved">Resolve ticket</option>
            </Select>
            <button
              type="submit"
              disabled={!canSend}
              className="press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85"
            >
              {note ? <Lock aria-hidden className="size-4" /> : <Send aria-hidden className="size-4" />}
              {note ? "Add note" : "Send reply"}
            </button>
          </div>
        </div>
      </form>

      <CannedPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        mode={mode}
        canned={canned}
        onInsert={(r) => insertCanned(r)}
        onNew={() => openEditor({ kind: "new", useFor: note ? "note" : "both" }, true)}
        onEdit={(response) => openEditor({ kind: "edit", response }, true)}
      />
      <CannedEditorDialog
        target={editorTarget}
        onClose={closeEditor}
        context={{ ...cannedContext, categories: categoriesInList(canned.list ?? []) }}
        onSaved={(response, message) => {
          canned.upsert(response);
          setResult({ ok: true, text: message });
        }}
      />
    </section>
  );
}
