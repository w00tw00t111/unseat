"use client";

// Reply to the requester, or add an internal note. The AI's draft (if any)
// is loaded into the box for the agent to check and send. Next to the send
// button, a status select can mark the ticket Pending or Resolved in the same
// click (sent first, then the status change, each with its own event).
//
// "Improve reply" (shown when AI is connected) asks the AI to polish the
// text in the box and replaces it; Undo puts the agent's own words back.
//
// Keyboard: r and n (see shortcuts.tsx) switch mode and focus the box with no
// animation; Ctrl/Cmd+Enter sends.

import { Lock, Send, Sparkles, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { improveReplyAction, sendAction, type SendInput } from "@/app/(app)/tickets/[number]/actions";
import { Select } from "@/components/shell/form-controls";
import { cn } from "@/lib/utils";
import { AiBadge } from "./chips";

export type ComposeMode = SendInput["mode"];

const GHOST =
  "press inline-flex h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium text-link outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-link/10";

/** Other components ask the reply box to open in a mode with this event. */
export const COMPOSE_EVENT = "ticket:compose";

export function ReplyBox({
  number,
  requesterName,
  draft,
  aiConnected,
}: {
  number: number;
  requesterName: string;
  draft: { messageId: string; bodyText: string } | null;
  aiConnected: boolean;
}) {
  const [mode, setMode] = useState<ComposeMode>("reply");
  const [body, setBody] = useState(draft?.bodyText ?? "");
  const [usingDraft, setUsingDraft] = useState(Boolean(draft));
  const [nextStatus, setNextStatus] = useState<SendInput["status"]>("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const [improving, startImprove] = useTransition();
  /** The agent's text before the AI rewrote it, for Undo. */
  const [beforeImprove, setBeforeImprove] = useState<string | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const onCompose = (event: Event) => {
      const wanted = (event as CustomEvent<{ mode: ComposeMode }>).detail.mode;
      setMode(wanted);
      textarea.current?.focus();
    };
    window.addEventListener(COMPOSE_EVENT, onCompose);
    return () => window.removeEventListener(COMPOSE_EVENT, onCompose);
  }, []);

  const send = () => {
    if (!body.trim() || pending) return;
    start(async () => {
      const outcome = await sendAction(number, { mode, bodyText: body, status: nextStatus });
      setResult({ ok: outcome.ok, text: outcome.message });
      // Clear the box once the message itself was saved, even if the status change failed.
      if (outcome.ok || outcome.message.includes("but the status")) {
        setBody("");
        setUsingDraft(false);
        setNextStatus("");
        setBeforeImprove(null);
      }
    });
  };

  const improve = () => {
    const original = body;
    if (!original.trim() || improving) return;
    startImprove(async () => {
      const outcome = await improveReplyAction(number, original);
      if (outcome.ok) {
        setBeforeImprove(original);
        setBody(outcome.text);
        setResult({ ok: true, text: "Reply improved. Check it before sending." });
      } else setResult({ ok: false, text: outcome.message });
    });
  };

  const undoImprove = () => {
    if (beforeImprove === null) return;
    setBody(beforeImprove);
    setBeforeImprove(null);
    setResult({ ok: true, text: "Your original text is back." });
  };

  const note = mode === "note";
  const segment = (active: boolean) =>
    cn(
      "press inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-md px-3 text-[0.82rem] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8 sm:flex-none",
      active ? "bg-card text-foreground shadow-xs" : "text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
    );

  return (
    <section aria-label="Write a reply" className={cn("rounded-xl border p-3 sm:p-4", note ? "border-warning/30 bg-warning-soft/50" : "bg-card")}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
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
          {usingDraft && !note && (
            <p className="flex items-center gap-1.5 text-[0.78rem] text-muted-foreground">
              <AiBadge />
              Draft loaded. Check it before sending.
            </p>
          )}
        </div>

        <label htmlFor="reply-body" className="sr-only">
          {note ? "Internal note, only agents see it" : `Reply to ${requesterName}`}
        </label>
        <textarea
          id="reply-body"
          ref={textarea}
          value={body}
          // Read-only while the AI rewrites it, so typing isn't lost when the new text lands.
          readOnly={improving}
          aria-busy={improving}
          onChange={(e) => {
            setBody(e.target.value);
            // Once the agent edits the improved text, Undo would throw their edits away.
            setBeforeImprove(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              send();
            }
          }}
          rows={6}
          placeholder={note ? "Only agents see notes. They're never emailed." : `Write to ${requesterName}…`}
          className="mt-3 block min-h-36 w-full resize-y rounded-lg border bg-background px-3 py-2.5 text-[0.9rem] leading-relaxed outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        />

        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p role="status" aria-live="polite" className={cn("text-[0.78rem]", result?.ok === false ? "text-destructive" : "text-muted-foreground")}>
            {pending ? (note ? "Adding note…" : "Sending…") : improving ? "Improving your reply…" : result?.text}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            {aiConnected && !note && (beforeImprove !== null ? (
              <button type="button" onClick={undoImprove} className={GHOST}>
                <Undo2 aria-hidden className="size-4" />
                Undo improvement
              </button>
            ) : (
              <button type="button" onClick={improve} disabled={improving || pending || !body.trim()} className={GHOST}>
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
              disabled={pending || !body.trim()}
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
