"use client";

// The /settings/fields list. Drag a row by its handle to reorder it, or use
// the Move up / Move down buttons (keyboard and touch screens can't drag).
// The new order shows at once and is saved in the background; if saving
// fails, the saved order comes back. No reorder animation: it's a direct
// manipulation, and motion would only lag behind the pointer.

import { ArrowDown, ArrowUp, GripVertical, Plus, RotateCcw } from "lucide-react";
import { useState, useTransition } from "react";
import { reorderFieldsAction, restoreFieldAction } from "@/app/(app)/settings/fields/actions";
import type { FieldDefinitionDto } from "@/lib/services/fields";
import { cn } from "@/lib/utils";
import { FieldDialog } from "./field-dialog";
import { FLAGS, TYPE_LABEL } from "./field-types";

const ICON_BUTTON =
  "press grid size-11 place-items-center rounded-lg text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-30 sm:size-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground";

function move<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function FieldsManager({ fields }: { fields: FieldDefinitionDto[] }) {
  const active = fields.filter((f) => !f.archived);
  const archived = fields.filter((f) => f.archived);

  // Local order, so a move shows before the server confirms. Reset whenever
  // the saved list changes (React's "adjust state on prop change" pattern).
  const savedKey = active.map((f) => f.id).join();
  const [order, setOrder] = useState(active);
  const [orderKey, setOrderKey] = useState(savedKey);
  if (orderKey !== savedKey) {
    setOrderKey(savedKey);
    setOrder(active);
  }

  const [dragging, setDragging] = useState<string | null>(null);
  const [editing, setEditing] = useState<FieldDefinitionDto | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogKey, setDialogKey] = useState(0);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const saveOrder = (next: FieldDefinitionDto[], moved: string) => {
    setOrder(next);
    start(async () => {
      const result = await reorderFieldsAction(next.map((f) => f.id));
      setStatus({ ok: result.ok, text: result.ok ? `Moved "${moved}"` : result.message });
      if (!result.ok) setOrder(active);
    });
  };

  const openDialog = (field: FieldDefinitionDto | null) => {
    setEditing(field);
    setDialogKey((k) => k + 1); // fresh form state every time it opens
    setDialogOpen(true);
  };

  const restore = (field: FieldDefinitionDto) =>
    start(async () => {
      const result = await restoreFieldAction(field.id);
      setStatus({ ok: result.ok, text: result.message });
    });

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-xl">
          <h2 className="text-lg">Ticket fields</h2>
          <p className="mt-1 text-[0.88rem] text-muted-foreground">
            Extra details on every ticket. Each one can be filtered, reported on and used in workflows.
          </p>
        </div>
        <button
          type="button"
          onClick={() => openDialog(null)}
          className="press inline-flex h-11 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85"
        >
          <Plus aria-hidden className="size-4" />
          Add field
        </button>
      </div>

      {order.length === 0 ? (
        <div className="grid place-items-center rounded-xl border border-dashed bg-card px-6 py-14 text-center">
          <p className="text-sm font-medium">No fields yet</p>
          <p className="mt-1 max-w-sm text-[0.82rem] text-muted-foreground">
            Add one for the details your team asks about every time, like the affected app or device.
          </p>
        </div>
      ) : (
        <ul aria-label="Ticket fields, in display order" className="divide-y rounded-xl border bg-card">
          {order.map((field, index) => {
            const flags = FLAGS.filter((flag) => field[flag.key] && flag.key !== "visibleToRequester");
            return (
              <li
                key={field.id}
                draggable
                onDragStart={(e) => {
                  setDragging(field.id);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(e) => {
                  if (!dragging || dragging === field.id) return;
                  e.preventDefault();
                  const from = order.findIndex((f) => f.id === dragging);
                  setOrder(move(order, from, index));
                }}
                onDragEnd={() => {
                  const moved = order.find((f) => f.id === dragging);
                  setDragging(null);
                  if (moved && order.map((f) => f.id).join() !== savedKey) saveOrder(order, moved.label);
                }}
                className={cn("flex items-center gap-2 px-2 py-2 sm:gap-3 sm:px-3", dragging === field.id && "bg-secondary/70")}
              >
                <span
                  aria-hidden
                  title="Drag to reorder"
                  className="hidden cursor-grab place-items-center text-muted-foreground active:cursor-grabbing sm:grid sm:size-8"
                >
                  <GripVertical className="size-4" />
                </span>

                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <span className="truncate text-sm font-medium">{field.label}</span>
                    <code className="font-mono text-[0.72rem] text-muted-foreground">{field.key}</code>
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[0.78rem] text-muted-foreground">
                    <span>{TYPE_LABEL[field.type]}</span>
                    {field.options.length > 0 && <span>· {field.options.length} options</span>}
                    {flags.map((flag) => (
                      <span key={flag.key} className="rounded-md bg-secondary px-1.5 py-0.5 text-[0.7rem] text-foreground">
                        {flag.short}
                      </span>
                    ))}
                  </p>
                  {field.dependsOn && (
                    <p className="mt-0.5 text-[0.78rem] text-muted-foreground">
                      <span aria-hidden>↳ </span>depends on {fields.find((f) => f.key === field.dependsOn)?.label ?? field.dependsOn}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center">
                  <button
                    type="button"
                    className={ICON_BUTTON}
                    disabled={index === 0 || pending}
                    onClick={() => saveOrder(move(order, index, index - 1), field.label)}
                    aria-label={`Move ${field.label} up`}
                  >
                    <ArrowUp aria-hidden className="size-4" />
                  </button>
                  <button
                    type="button"
                    className={ICON_BUTTON}
                    disabled={index === order.length - 1 || pending}
                    onClick={() => saveOrder(move(order, index, index + 1), field.label)}
                    aria-label={`Move ${field.label} down`}
                  >
                    <ArrowDown aria-hidden className="size-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => openDialog(field)}
                    className="press ml-1 inline-flex h-11 items-center rounded-lg border bg-card px-3 text-[0.82rem] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary"
                    aria-label={`Edit ${field.label}`}
                  >
                    Edit
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <p
        role="status"
        aria-live="polite"
        className={cn("mt-2 min-h-5 text-[0.8rem]", status?.ok === false ? "text-destructive" : "text-muted-foreground")}
      >
        {pending ? "Saving…" : status?.text}
      </p>

      {archived.length > 0 && (
        <section aria-labelledby="archived-heading" className="mt-8">
          <h3 id="archived-heading" className="text-[0.9rem] font-medium">
            Archived
          </h3>
          <p className="mt-1 mb-3 text-[0.82rem] text-muted-foreground">
            Hidden from tickets. Old values are kept, so restoring brings them back.
          </p>
          <ul className="divide-y rounded-xl border bg-card">
            {archived.map((field) => (
              <li key={field.id} className="flex items-center gap-3 px-4 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-muted-foreground">
                    {field.label} <code className="ml-1 font-mono text-[0.72rem]">{field.key}</code>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => restore(field)}
                  disabled={pending}
                  className="press inline-flex h-11 items-center gap-1.5 rounded-lg border bg-card px-3 text-[0.82rem] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary"
                >
                  <RotateCcw aria-hidden className="size-3.5" />
                  Restore field
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <FieldDialog
        key={dialogKey}
        field={editing}
        fields={active}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onDone={(message) => setStatus({ ok: true, text: message })}
      />
    </div>
  );
}
