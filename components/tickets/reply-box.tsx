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

import { Lock, Send, Sparkles, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { improveReplyAction, sendAction, type SendInput } from "@/app/(app)/tickets/[number]/actions";
import { RichReply, type RichReplyHandle, type RichReplyValue } from "@/components/editor/rich-reply";
import { Select } from "@/components/shell/form-controls";
import { formatBytes, MAX_MESSAGE_BYTES } from "@/lib/attachments/rules";
import type { UploadMode } from "@/lib/services/attachments";
import { cn } from "@/lib/utils";
import { AiBadge } from "./chips";

export type ComposeMode = SendInput["mode"];

const GHOST =
  "press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium text-link outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-link/10";

/** Other components ask the reply box to open in a mode with this event. */
export const COMPOSE_EVENT = "ticket:compose";

const EMPTY: RichReplyValue = { bodyHtml: "", bodyText: "", attachmentIds: [], uploading: false, totalBytes: 0 };

export function ReplyBox({
  number,
  requesterName,
  draft,
  aiConnected,
  uploadMode,
  notesOnly = false,
}: {
  number: number;
  requesterName: string;
  draft: { messageId: string; bodyText: string } | null;
  aiConnected: boolean;
  /** Where files go on this install; "none" hides the picture and attach buttons. */
  uploadMode: UploadMode;
  /** Runbook task tickets: internal notes only, never an email to anyone. */
  notesOnly?: boolean;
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

  useEffect(() => {
    const onCompose = (event: Event) => {
      const wanted = (event as CustomEvent<{ mode: ComposeMode }>).detail.mode;
      setMode(notesOnly ? "note" : wanted);
      editor.current?.focus();
    };
    window.addEventListener(COMPOSE_EVENT, onCompose);
    return () => window.removeEventListener(COMPOSE_EVENT, onCompose);
  }, [notesOnly]);

  const hasContent = Boolean(value.bodyText.trim() || value.attachmentIds.length || /<img\s/i.test(value.bodyHtml));
  const tooBig = value.totalBytes > MAX_MESSAGE_BYTES;
  const canSend = hasContent && !value.uploading && !tooBig && !pending;

  const onChange = (next: RichReplyValue) => {
    setValue(next);
    // Once the agent empties the box, what they write next is theirs, not the AI's draft.
    if (usingDraft && !next.bodyText.trim() && !/<img\s/i.test(next.bodyHtml)) setUsingDraft(false);
    if (beforeImprove !== null) {
      if (improvedHtml.current === null) improvedHtml.current = next.bodyHtml;
      else if (next.bodyHtml !== improvedHtml.current) setBeforeImprove(null);
    }
  };

  const send = () => {
    if (!canSend) return;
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
    <section aria-label="Write a reply" className={cn("rounded-xl border p-3 sm:p-4", note ? "border-warning/30 bg-warning-soft/50" : "bg-card")}>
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
          onSubmit={send}
          className="mt-3"
        />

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
    </section>
  );
}
