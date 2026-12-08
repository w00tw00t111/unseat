"use client";

// Save or edit a canned response, in a modal over whatever the agent was
// doing (the ticket, the picker, or the settings list).
//
// The text uses the same editor as replies. "Insert placeholder" adds
// {{requester.first_name}} and the like, filled in from the ticket when the
// response is inserted; {{cursor}} marks where the cursor lands.
//
// Scope: agents save personal responses only; admins also pick everyone or
// one department. A response's scope doesn't change once saved: an admin
// shares a copy instead (see the settings page).

import { useId, useRef, useState, useTransition } from "react";
import { saveCannedAction } from "@/app/(app)/canned-responses/actions";
import { RichReply, type RichReplyHandle, type RichReplyValue } from "@/components/editor/rich-reply";
import { FormMessage, Input, Label, Select } from "@/components/shell/form-controls";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { scopeLabel, toShortcut, type CannedResponseDto, type CannedScope, type CannedUseFor } from "@/lib/canned/view";
import { CANNED_PLACEHOLDERS } from "@/lib/workflows/template";

export type CannedEditorTarget =
  /** A new response, optionally starting from the reply box's draft. */
  | { kind: "new"; bodyHtml?: string; useFor?: CannedUseFor }
  | { kind: "edit"; response: CannedResponseDto };

export type CannedContext = {
  isAdmin: boolean;
  /** Active departments, for an admin's scope list. */
  departments: { id: string; label: string }[];
  /** Categories already in use, offered as suggestions. */
  categories: string[];
};

export function CannedEditorDialog({
  target,
  onClose,
  context,
  onSaved,
}: {
  /** Null: closed. */
  target: CannedEditorTarget | null;
  onClose: () => void;
  context: CannedContext;
  onSaved: (response: CannedResponseDto, message: string) => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto p-5 sm:max-w-2xl" data-testid="canned-editor">
        {/* Keyed, so each opening starts from its own response. */}
        {target && <EditorForm key={target.kind === "edit" ? target.response.id : "new"} target={target} context={context} onClose={onClose} onSaved={onSaved} />}
      </DialogContent>
    </Dialog>
  );
}

function EditorForm({ target, context, onClose, onSaved }: { target: CannedEditorTarget; context: CannedContext; onClose: () => void; onSaved: (response: CannedResponseDto, message: string) => void }) {
  const ids = useId();
  const editing = target.kind === "edit" ? target.response : null;
  const startHtml = editing?.bodyHtml ?? (target.kind === "new" ? target.bodyHtml : undefined) ?? "";
  const [title, setTitle] = useState(editing?.title ?? "");
  const [shortcut, setShortcut] = useState(editing?.shortcut ?? "");
  const [category, setCategory] = useState(editing?.category ?? "");
  const [useFor, setUseFor] = useState<CannedUseFor>(editing?.useFor ?? (target.kind === "new" ? (target.useFor ?? "both") : "both"));
  // "personal", "everyone", or a department's id.
  const [scope, setScope] = useState<string>("personal");
  const [body, setBody] = useState<RichReplyValue | null>(null);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const editor = useRef<RichReplyHandle>(null);

  const save = () =>
    start(async () => {
      const scopeValue: CannedScope = scope === "personal" || scope === "everyone" ? scope : "team";
      const result = await saveCannedAction({
        id: editing?.id,
        title,
        shortcut: shortcut.trim() || null,
        category: category.trim() || null,
        // Unchanged text: send what was there (the editor reports on its first change).
        bodyHtml: body?.bodyHtml ?? startHtml,
        useFor,
        ...(editing ? {} : { scope: scopeValue, teamId: scopeValue === "team" ? scope : null }),
      });
      if (result.ok) {
        onSaved(result.value, result.message);
        onClose();
      } else {
        setIssues(result.issues);
        setError(Object.keys(result.issues).length ? null : result.message);
      }
    });

  const fieldError = (key: string) =>
    issues[key] ? (
      <p id={`${ids}-${key}-error`} className="text-[0.8rem] text-destructive">
        {issues[key]}
      </p>
    ) : null;

  return (
    <>
      <DialogHeader>
        <DialogTitle className="text-lg">{editing ? `Edit "${editing.title}"` : "Save a canned response"}</DialogTitle>
        <DialogDescription>
          {editing
            ? `${scopeLabel(editing)}. Changes apply the next time it's inserted.`
            : "Insert it into any reply from the canned responses button, Ctrl+/ or by typing / and its shortcut."}
        </DialogDescription>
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
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-title`}>Title</Label>
            <Input
              id={`${ids}-title`}
              value={title}
              maxLength={120}
              autoComplete="off"
              autoFocus
              placeholder="Password reset steps"
              onChange={(e) => setTitle(e.target.value)}
              aria-invalid={!!issues.title}
              aria-describedby={issues.title ? `${ids}-title-error` : undefined}
            />
            {fieldError("title")}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-shortcut`}>Shortcut</Label>
            <div className="relative">
              <span aria-hidden className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 font-mono text-[0.85rem] text-muted-foreground">
                /
              </span>
              <Input
                id={`${ids}-shortcut`}
                value={shortcut}
                maxLength={40}
                autoComplete="off"
                placeholder={toShortcut(title).slice(0, 20).replace(/-+$/, "") || "pw-reset"}
                onChange={(e) => setShortcut(e.target.value.toLowerCase().replace(/\s+/g, "-"))}
                className="pl-6 font-mono"
                aria-invalid={!!issues.shortcut}
                aria-describedby={issues.shortcut ? `${ids}-shortcut-error` : undefined}
              />
            </div>
            {fieldError("shortcut")}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-category`}>Category</Label>
            <Input id={`${ids}-category`} value={category} maxLength={60} list={`${ids}-categories`} autoComplete="off" placeholder="Accounts" onChange={(e) => setCategory(e.target.value)} />
            <datalist id={`${ids}-categories`}>
              {context.categories.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-use`}>Use in</Label>
            <Select id={`${ids}-use`} value={useFor} onChange={(e) => setUseFor(e.target.value as CannedUseFor)}>
              <option value="both">Replies and notes</option>
              <option value="reply">Replies only</option>
              <option value="note">Internal notes only</option>
            </Select>
          </div>
          <div className="grid gap-1.5">
            {/* A label only points at the select; the fixed scope is plain text under a heading-like span. */}
            {!editing && context.isAdmin ? (
              <Label htmlFor={`${ids}-scope`}>Who sees it</Label>
            ) : (
              <span id={`${ids}-scope-label`} className="text-[0.82rem] leading-snug font-medium">
                Who sees it
              </span>
            )}
            {editing ? (
              <p aria-labelledby={`${ids}-scope-label`} className="flex h-11 items-center text-[0.85rem] text-muted-foreground sm:h-9">
                {scopeLabel(editing)}
              </p>
            ) : context.isAdmin ? (
              <Select id={`${ids}-scope`} value={scope} onChange={(e) => setScope(e.target.value)} aria-invalid={!!issues.teamId}>
                <option value="personal">Only me</option>
                <option value="everyone">Everyone</option>
                {context.departments.length > 0 && (
                  <optgroup label="One department (and the ones below it)">
                    {context.departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.label}
                      </option>
                    ))}
                  </optgroup>
                )}
              </Select>
            ) : (
              <p aria-labelledby={`${ids}-scope-label`} className="flex h-11 items-center text-[0.85rem] text-muted-foreground sm:h-9">
                Only me
              </p>
            )}
            {fieldError("teamId")}
          </div>
        </div>
        {!editing && !context.isAdmin && (
          <p className="-mt-2 text-[0.78rem] text-muted-foreground">Admins share responses with a department or everyone. Once it&apos;s saved, you can suggest it to them.</p>
        )}

        <div className="grid gap-1.5">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <Label htmlFor={`${ids}-body`}>Text</Label>
            <label htmlFor={`${ids}-placeholder`} className="sr-only">
              Insert placeholder
            </label>
            <Select
              id={`${ids}-placeholder`}
              value=""
              onChange={(e) => {
                const value = e.target.value;
                if (value) editor.current?.insertHtml(value === "{{requester.first_name}}" ? '{{requester.first_name | "there"}}' : value);
                e.target.value = "";
              }}
              className="w-auto text-[0.8rem] sm:h-8"
            >
              <option value="">Insert placeholder…</option>
              {CANNED_PLACEHOLDERS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
              <option value="{{cursor}}">{"{{cursor}}"} (cursor goes here)</option>
            </Select>
          </div>
          <RichReply
            ref={editor}
            id={`${ids}-body`}
            ticketNumber={0}
            uploadMode="none"
            label="Canned response text"
            placeholder={'Hi {{requester.first_name | "there"}}, …'}
            initialHtml={startHtml}
            onChange={setBody}
          />
          <p className={issues.bodyHtml ? "text-[0.8rem] text-destructive" : "text-[0.78rem] text-muted-foreground"}>
            {issues.bodyHtml ?? 'The text after | is used when the ticket has no value, as in {{requester.first_name | "there"}}. Pictures aren\'t saved.'}
          </p>
        </div>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" className="press h-11 sm:h-9" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" className="press h-11 sm:h-9" disabled={pending}>
            {pending ? "Saving…" : editing ? "Save changes" : "Save response"}
          </Button>
        </div>
      </form>
    </>
  );
}
