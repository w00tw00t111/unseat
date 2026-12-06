"use client";

// The split dialog: the new ticket's subject and requester, what it copies
// from this ticket, and the notice to the requester. Defaults come from the
// server (splitDefaultsAction); the split itself checks everything again.

import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useState, useTransition } from "react";
import { splitDefaultsAction, splitTicketAction } from "@/app/(app)/tickets/[number]/split-clone-actions";
import { Field, FormMessage, Input } from "@/components/shell/form-controls";
import { Textarea } from "@/components/ui/textarea";
import { formatBytes } from "@/lib/attachments/rules";
import type { SplitDefaults } from "@/lib/services/ticket-split";
import { PRIORITY_LABEL } from "../chips";
import { BACKDROP, CHECK_ROW, CHECKBOX, POPUP, PRIMARY, SECONDARY, SECTION_LABEL } from "./dialog-styles";

export type SplitTarget = { mode: "messages"; messageIds: string[] } | { mode: "excerpt"; messageId: string; text: string };

type BuiltIn = "team" | "category" | "tags" | "priority" | "assignee";

export function SplitDialog({
  number,
  target,
  open,
  onClose,
  onDone,
}: {
  number: number;
  /** The last split asked for; kept while the dialog closes, so its content doesn't jump. */
  target: SplitTarget | null;
  open: boolean;
  onClose: () => void;
  onDone: (result: { newNumber: number; message: string }) => void;
}) {
  return (
    <Dialog.Root open={open && target !== null} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className={BACKDROP} />
        <Dialog.Popup className={POPUP}>
          {/* Mounted while open, keyed by target: each split starts from fresh defaults. */}
          {target && <SplitForm key={JSON.stringify(target)} number={number} target={target} onDone={onDone} />}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function SplitForm({ number, target, onDone }: { number: number; target: SplitTarget; onDone: (result: { newNumber: number; message: string }) => void }) {
  const [defaults, setDefaults] = useState<SplitDefaults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [loading, startLoading] = useTransition();
  const [pending, start] = useTransition();

  // Load the dialog's defaults once, when it opens.
  useEffect(() => {
    startLoading(async () => {
      const result = await splitDefaultsAction(
        target.mode === "messages" ? { number, messageIds: target.messageIds } : { number, excerptMessageId: target.messageId },
      );
      if (result.ok) setDefaults(result.defaults);
      else setError(result.message);
    });
  }, [number, target]);

  const submit = (form: FormData) => {
    if (!defaults) return;
    setError(null);
    setIssues({});
    const copy = (key: BuiltIn) => form.get(`copy-${key}`) === "on";
    start(async () => {
      const result = await splitTicketAction({
        number,
        mode: target.mode,
        ...(target.mode === "messages"
          ? { messageIds: target.messageIds, includeLaterFromSender: form.get("later") === "on" }
          : { excerpt: { messageId: target.messageId, text: target.text }, copyAttachmentIds: form.getAll("file").map(String) }),
        subject: String(form.get("subject") ?? ""),
        requesterEmail: String(form.get("requester") ?? "").trim() || undefined,
        fields: {
          team: copy("team"),
          category: copy("category"),
          tags: copy("tags"),
          priority: copy("priority"),
          assignee: copy("assignee"),
          custom: form.getAll("custom").map(String),
        },
        notifyRequester: form.get("notify") === "on",
        noticeText: String(form.get("notice") ?? "").trim() || undefined,
      });
      if (!result.ok) {
        setError(result.message);
        setIssues(result.issues);
        return;
      }
      onDone({ newNumber: result.newNumber, message: result.message });
    });
  };

  const count = target.mode === "messages" ? target.messageIds.length : 0;
  const builtIns: { key: BuiltIn; label: string; value: string | null }[] = defaults
    ? [
        { key: "team", label: "Department", value: defaults.copyable.team },
        { key: "category", label: "Category", value: defaults.copyable.category },
        { key: "priority", label: "Priority", value: PRIORITY_LABEL[defaults.copyable.priority as keyof typeof PRIORITY_LABEL] ?? defaults.copyable.priority },
        { key: "tags", label: "Tags", value: defaults.copyable.tags.length ? defaults.copyable.tags.map((t) => `#${t}`).join(" ") : null },
        { key: "assignee", label: "Assignee", value: defaults.copyable.assignee },
      ]
    : [];

  return (
    <>
      <Dialog.Title className="text-base font-medium">
        {target.mode === "excerpt" ? "Split the selection into a new ticket" : count === 1 ? "Split this message into a new ticket" : `Split ${count} messages into a new ticket`}
      </Dialog.Title>
      <Dialog.Description className="text-[0.85rem] text-muted-foreground">
        {target.mode === "excerpt"
          ? "The selected text becomes the new ticket's first message. The original message stays as it is."
          : "The messages move with their files, and replies to those emails will land on the new ticket."}
      </Dialog.Description>

      {target.mode === "excerpt" && (
        <blockquote className="max-h-32 overflow-y-auto rounded-lg border-l-2 border-primary/50 bg-secondary/60 px-3 py-2 text-[0.85rem] whitespace-pre-wrap">
          {target.text}
        </blockquote>
      )}

      {!defaults ? (
        loading || !error ? (
          <div aria-busy="true" className="grid gap-2 py-2">
            <div className="h-9 animate-pulse rounded-lg bg-secondary motion-reduce:animate-none" />
            <div className="h-9 animate-pulse rounded-lg bg-secondary motion-reduce:animate-none" />
          </div>
        ) : (
          <FormMessage tone="error">{error}</FormMessage>
        )
      ) : (
        <form action={submit} className="grid gap-4">
          <Field label="Subject" htmlFor="split-subject" error={issues.subject}>
            <Input id="split-subject" name="subject" required maxLength={500} defaultValue={defaults.subject} autoFocus placeholder="What the new ticket is about" />
          </Field>
          <Field label="Requester" htmlFor="split-requester" hint="Who the new ticket is for. Any email address." error={issues.requesterEmail}>
            <Input id="split-requester" name="requester" type="email" defaultValue={defaults.requesterEmail} />
          </Field>

          {target.mode === "messages" && count === 1 && defaults.laterFromSender > 0 && (
            <label className={CHECK_ROW}>
              <input type="checkbox" name="later" className={CHECKBOX} />
              Also move {defaults.laterFromSender === 1 ? "the later message" : `the ${defaults.laterFromSender} later messages`} from this sender
            </label>
          )}

          {target.mode === "excerpt" && defaults.files.length > 0 && (
            <fieldset className="grid gap-0.5">
              <legend className={SECTION_LABEL}>Copy files from the message</legend>
              {defaults.files.map((file) => (
                <label key={file.id} className={CHECK_ROW}>
                  <input type="checkbox" name="file" value={file.id} className={CHECKBOX} />
                  <span className="min-w-0 flex-1 truncate">{file.filename}</span>
                  <span className="text-[0.78rem] text-muted-foreground tabular-nums">{formatBytes(file.size)}</span>
                </label>
              ))}
            </fieldset>
          )}

          <fieldset className="grid gap-0.5">
            <legend className={SECTION_LABEL}>Copy from #{number}</legend>
            {builtIns.map((row) => (
              <label key={row.key} className={CHECK_ROW}>
                <input type="checkbox" name={`copy-${row.key}`} defaultChecked className={CHECKBOX} />
                <span className="w-24 shrink-0">{row.label}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{row.value ?? "none"}</span>
              </label>
            ))}
            {defaults.copyable.custom.map((field) => (
              <label key={field.key} className={CHECK_ROW}>
                <input type="checkbox" name="custom" value={field.key} defaultChecked className={CHECKBOX} />
                <span className="w-24 shrink-0">{field.label}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{field.value}</span>
              </label>
            ))}
          </fieldset>

          <fieldset className="grid gap-1.5">
            <label className={CHECK_ROW}>
              <input type="checkbox" name="notify" defaultChecked className={CHECKBOX} />
              Email the requester about the new ticket
            </label>
            <Textarea
              name="notice"
              aria-label="Email to the requester"
              defaultValue={defaults.noticeText}
              rows={3}
              maxLength={5000}
              className="bg-card text-[0.85rem]"
            />
            <p className="text-[0.78rem] text-muted-foreground">
              Sent from the new ticket. <code className="font-mono">{"{{ticket.number}}"}</code> becomes its number.
            </p>
          </fieldset>

          {error && <FormMessage tone="error">{error}</FormMessage>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Dialog.Close className={SECONDARY}>Keep it here</Dialog.Close>
            <button type="submit" disabled={pending} className={PRIMARY}>
              {pending ? "Splitting…" : "Open new ticket"}
            </button>
          </div>
        </form>
      )}
    </>
  );
}
