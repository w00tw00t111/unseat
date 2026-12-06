"use client";

// The clone dialog: one row per new ticket (its requester and subject), what
// each copy takes from this ticket, and whether to send the usual
// acknowledgement. Opened from the ticket's More menu.

import { Dialog } from "@base-ui/react/dialog";
import { Plus, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { cloneDefaultsAction, cloneTicketAction } from "@/app/(app)/tickets/[number]/split-clone-actions";
import { FormMessage, Input, Label } from "@/components/shell/form-controls";
import { formatBytes, MAX_MESSAGE_BYTES } from "@/lib/attachments/rules";
import type { CloneDefaults } from "@/lib/services/ticket-clone";
import { cn } from "@/lib/utils";
import { BACKDROP, CHECK_ROW, CHECKBOX, POPUP, PRIMARY, SECONDARY, SECTION_LABEL } from "../split/dialog-styles";

/** Same cap as the service (MAX_CLONES): each copy is its own ticket. */
const MAX_COPIES = 20;

type Row = { key: number; requesterEmail: string; subject: string };

const INCLUDES = [
  { key: "description", label: "Description (the first message)" },
  { key: "attachments", label: "Its files" },
  { key: "priority", label: "Priority" },
  { key: "category", label: "Category" },
  { key: "team", label: "Department" },
  { key: "tags", label: "Tags" },
  { key: "custom", label: "Custom fields" },
  { key: "assignee", label: "Assignee" },
  { key: "collaborators", label: "People added to the ticket" },
  { key: "recipients", label: "Extra reply recipients" },
] as const;
type IncludeKey = (typeof INCLUDES)[number]["key"];

export function CloneDialog({ number, open, onOpenChange }: { number: number; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={BACKDROP} />
        {/* The form mounts each time the dialog opens, so it starts from fresh defaults. */}
        <Dialog.Popup className={POPUP}>
          <CloneForm number={number} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function CloneForm({ number }: { number: number }) {
  const [defaults, setDefaults] = useState<CloneDefaults | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [include, setInclude] = useState<Record<IncludeKey, boolean> | null>(null);
  const [acknowledge, setAcknowledge] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ newNumbers: number[]; message: string } | null>(null);
  const [pending, start] = useTransition();
  const nextKey = useRef(1);

  // Load the dialog's defaults once, when it opens.
  useEffect(() => {
    start(async () => {
      const result = await cloneDefaultsAction(number);
      if (!result.ok) return setError(result.message);
      const d = result.defaults;
      setDefaults(d);
      setRows([{ key: 0, requesterEmail: d.requesterEmail, subject: d.subject }]);
      setInclude({
        description: d.hasDescription,
        // Big files make a slow clone; leave them for the agent to tick.
        attachments: d.files.count > 0 && d.files.bytes <= MAX_MESSAGE_BYTES,
        priority: true,
        category: true,
        team: true,
        tags: true,
        custom: true,
        assignee: false,
        collaborators: false,
        recipients: false,
      });
    });
  }, [number]);

  const update = (key: number, patch: Partial<Row>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const addRow = () =>
    setRows((all) => (all.length >= MAX_COPIES ? all : [...all, { key: nextKey.current++, requesterEmail: "", subject: defaults?.subject ?? "" }]));

  const submit = () => {
    if (!include) return;
    setError(null);
    start(async () => {
      const result = await cloneTicketAction({
        number,
        copies: rows.map((r) => ({ requesterEmail: r.requesterEmail.trim() || undefined, subject: r.subject.trim() || undefined })),
        include,
        acknowledge,
      });
      if (!result.ok) return setError(result.message);
      setDone({ newNumbers: result.newNumbers, message: result.message });
    });
  };

  const disabledInclude = (key: IncludeKey) =>
    (key === "description" && !defaults?.hasDescription) ||
    (key === "attachments" && (!include?.description || !defaults?.files.count)) ||
    (key === "collaborators" && !defaults?.collaborators) ||
    (key === "recipients" && !defaults?.recipients) ||
    (key === "custom" && !defaults?.custom.length);

  return (
    <>
      <Dialog.Title className="text-base font-medium">Clone #{number}</Dialog.Title>
      <Dialog.Description className="text-[0.85rem] text-muted-foreground">
        Each copy is a new ticket of its own, linked back to this one. Nothing on this ticket changes.
      </Dialog.Description>

      {done ? (
        <div className="grid gap-3">
          <FormMessage tone="success">{done.message}</FormMessage>
          <ul className="flex flex-wrap gap-2">
            {done.newNumbers.map((n) => (
              <li key={n}>
                <Link href={`/tickets/${n}`} className={SECONDARY}>
                  Open #{n}
                </Link>
              </li>
            ))}
          </ul>
          <div className="flex justify-end">
            <Dialog.Close className={PRIMARY}>Done</Dialog.Close>
          </div>
        </div>
      ) : !defaults || !include ? (
        error ? (
          <FormMessage tone="error">{error}</FormMessage>
        ) : (
          <div aria-busy="true" className="grid gap-2 py-2">
            <div className="h-9 animate-pulse rounded-lg bg-secondary motion-reduce:animate-none" />
            <div className="h-9 animate-pulse rounded-lg bg-secondary motion-reduce:animate-none" />
          </div>
        )
      ) : (
        <form action={submit} className="grid gap-4">
          <fieldset className="grid gap-2">
            <legend className={cn(SECTION_LABEL, "mb-1")}>
              {rows.length === 1 ? "New ticket" : `${rows.length} new tickets`}
            </legend>
            <div className="hidden grid-cols-[1fr_1fr_2.75rem] gap-2 sm:grid sm:grid-cols-[1fr_1fr_2.25rem]">
              <Label>Requester email</Label>
              <Label>Subject</Label>
            </div>
            {rows.map((row, index) => (
              <div key={row.key} className="grid grid-cols-[1fr_2.75rem] gap-2 sm:grid-cols-[1fr_1fr_2.25rem]">
                <Input
                  type="email"
                  aria-label={`Requester email for copy ${index + 1}`}
                  placeholder={defaults.requesterEmail}
                  value={row.requesterEmail}
                  onChange={(e) => update(row.key, { requesterEmail: e.target.value })}
                  className="col-span-1"
                />
                <Input
                  aria-label={`Subject for copy ${index + 1}`}
                  maxLength={500}
                  value={row.subject}
                  onChange={(e) => update(row.key, { subject: e.target.value })}
                  className="col-start-1 row-start-2 sm:col-start-auto sm:row-start-auto"
                />
                <button
                  type="button"
                  aria-label={`Remove copy ${index + 1}`}
                  disabled={rows.length === 1}
                  onClick={() => setRows((all) => all.filter((r) => r.key !== row.key))}
                  className={cn(SECONDARY, "col-start-2 row-span-2 row-start-1 w-11 px-0 disabled:opacity-40 sm:row-span-1 sm:col-start-auto sm:w-9")}
                >
                  <X aria-hidden className="size-4" />
                </button>
              </div>
            ))}
            <button type="button" onClick={addRow} disabled={rows.length >= MAX_COPIES} className={cn(SECONDARY, "justify-self-start")}>
              <Plus aria-hidden className="size-4" />
              Add a copy for someone else
            </button>
          </fieldset>

          <fieldset className="grid gap-0.5 sm:grid-cols-2">
            <legend className={cn(SECTION_LABEL, "mb-1")}>Each copy takes</legend>
            {INCLUDES.map(({ key, label }) => (
              <label key={key} className={cn(CHECK_ROW, disabledInclude(key) && "cursor-not-allowed opacity-50")}>
                <input
                  type="checkbox"
                  className={CHECKBOX}
                  checked={include[key] && !disabledInclude(key)}
                  disabled={disabledInclude(key)}
                  onChange={(e) => setInclude({ ...include, [key]: e.target.checked })}
                />
                <span>
                  {label}
                  {key === "custom" && defaults.custom.length > 0 && (
                    <span className="block text-[0.78rem] text-muted-foreground">
                      {defaults.custom.map((f) => `${f.label}: ${f.value}`).join(" · ")}
                    </span>
                  )}
                  {key === "attachments" && defaults.files.count > 0 && (
                    <span className="ml-1 text-muted-foreground tabular-nums">
                      ({defaults.files.count}, {formatBytes(defaults.files.bytes)})
                    </span>
                  )}
                </span>
              </label>
            ))}
          </fieldset>

          <label className={CHECK_ROW}>
            <input type="checkbox" className={CHECKBOX} checked={acknowledge} onChange={(e) => setAcknowledge(e.target.checked)} />
            Send each requester the usual acknowledgement email
          </label>

          {error && <FormMessage tone="error">{error}</FormMessage>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Dialog.Close className={SECONDARY}>Cancel</Dialog.Close>
            <button type="submit" disabled={pending} className={PRIMARY}>
              {pending ? "Cloning…" : rows.length === 1 ? "Create 1 ticket" : `Create ${rows.length} tickets`}
            </button>
          </div>
        </form>
      )}
    </>
  );
}
