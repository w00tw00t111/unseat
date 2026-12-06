"use client";

// The ticket's right-hand panel: requester, then every field. Each change is
// saved on its own as soon as it's made (one service call, one event), and
// a short status line says whether it worked.
//
// The inputs are uncontrolled, so a choice shows at once while it saves.
// They remount whenever the saved ticket changes (or a save fails), which
// puts the saved values back without any syncing code.
//
// Dependent dropdowns (Make → Model → Color) show in chain order. A child
// stays disabled until its parent has a value and lists only the options
// under it. Changing a parent clears the children on screen at once (the
// server clears them in the same save) and offers Undo.
//
// Moving the ticket to another department, or taking yourself off it, can
// hide it from you: then the page goes back to the inbox, which says why.

import { UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import {
  addCollaboratorAction,
  moveTicketAction,
  removeCollaboratorAction,
  updateTicketAction,
  type ActionResult,
  type ReachResult,
  type TicketPatch,
} from "@/app/(app)/tickets/[number]/actions";
import { FieldInput } from "@/components/fields/field-input";
import { Input, Label, Select } from "@/components/shell/form-controls";
import { chainOrder, clearInvalidChildren, optionsFor, parentOf } from "@/lib/fields/chain";
import type { FieldDefForSchema } from "@/lib/fields/schema";
import type { TicketDto } from "@/lib/services/tickets";
import { cn } from "@/lib/utils";
import { PRIORITY_LABEL, STATUS_LABEL } from "./chips";
import { DepartmentField, type DepartmentOption } from "./department-field";
import { PeopleOnTicket, type TicketPerson } from "./people-on-ticket";

export type SidebarField = FieldDefForSchema & {
  description: string | null;
  requiredToResolve: boolean;
  requiredForAgents: boolean;
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="border-b px-4 py-4 last:border-b-0">
      <h2 id={id} className="mb-3 text-[0.72rem] font-medium tracking-wide text-muted-foreground uppercase">{title}</h2>
      <div className="grid gap-3">{children}</div>
    </section>
  );
}

export function TicketSidebar({
  ticket,
  fields,
  assignees,
  currentUserId,
  departments,
  keepsAccess,
  collaborators,
}: {
  ticket: TicketDto;
  fields: SidebarField[];
  /** Agents and admins; `inTeam` marks the ticket department's members, listed first. */
  assignees: { id: string; name: string; inTeam?: boolean }[];
  currentUserId: string;
  departments: DepartmentOption[];
  keepsAccess: "all" | string[];
  collaborators: TicketPerson[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [status, setStatus] = useState<{ ok: boolean; text: string; undo?: TicketPatch } | null>(null);
  const [failures, setFailures] = useState(0);

  /** Runs one change and reports it. `undo`: a patch that reverses it, offered next to the message. */
  const act = (run: () => Promise<ActionResult | ReachResult>, why: "moved" | "removed" | null, undo?: TicketPatch) =>
    start(async () => {
      const result = await run();
      if ("visible" in result && !result.visible && why) {
        router.push(`/tickets?left=${ticket.number}&why=${why}`);
        return;
      }
      setStatus({ ok: result.ok, text: result.message, undo: result.ok ? undo : undefined });
      if (!result.ok) setFailures((n) => n + 1);
    });
  const save = (patch: TicketPatch, message: string, undo?: TicketPatch) => act(() => updateTicketAction(ticket.number, patch, message), null, undo);
  const inTeam = assignees.filter((a) => a.inTeam);
  const others = assignees.filter((a) => !a.inTeam);

  return (
    <aside aria-label="Ticket details" className="rounded-xl border bg-card">
      <Section title="Requester">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-secondary text-muted-foreground">
            <UserRound aria-hidden className="size-4" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-[0.88rem] font-medium">{ticket.requester.name}</p>
            <a
              href={`mailto:${ticket.requester.email}`}
              className="block truncate text-[0.8rem] text-link underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
            >
              {ticket.requester.email}
            </a>
          </div>
        </div>
      </Section>

      <div key={`${ticket.updatedAt}:${failures}`}>
      <Section title="Properties">
        <div className="grid gap-1.5">
          <Label htmlFor="ticket-status">Status</Label>
          <Select
            id="ticket-status"
            defaultValue={ticket.status}
            disabled={pending}
            onChange={(e) => save({ status: e.target.value as TicketDto["status"] }, "Status saved")}
          >
            {Object.entries(STATUS_LABEL).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </Select>
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="ticket-priority">Priority</Label>
          <Select
            id="ticket-priority"
            defaultValue={ticket.priority}
            disabled={pending}
            onChange={(e) => save({ priority: e.target.value as TicketDto["priority"] }, "Priority saved")}
          >
            {Object.entries(PRIORITY_LABEL).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </Select>
        </div>

        <DepartmentField
          current={ticket.team}
          departments={departments}
          keepsAccess={keepsAccess}
          disabled={pending}
          onMove={(teamId) => act(() => moveTicketAction(ticket.number, teamId), "moved")}
        />

        <div className="grid gap-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="ticket-assignee">Assignee</Label>
            {ticket.assignee?.id !== currentUserId && (
              <button
                type="button"
                disabled={pending}
                onClick={() => save({ assigneeId: currentUserId }, "Assigned to you")}
                className="press -my-2 inline-flex min-h-11 items-center rounded px-1 text-[0.78rem] text-link outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0 [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
              >
                Assign to me
              </button>
            )}
          </div>
          <Select
            id="ticket-assignee"
            defaultValue={ticket.assignee?.id ?? ""}
            disabled={pending}
            onChange={(e) => save({ assigneeId: e.target.value || null }, e.target.value ? "Assignee saved" : "Unassigned")}
          >
            <option value="">Unassigned</option>
            {inTeam.length > 0 && ticket.team ? (
              <>
                <optgroup label={`In ${ticket.team.name}`}>
                  {inTeam.map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </optgroup>
                {others.length > 0 && (
                  <optgroup label="Other departments">
                    {others.map((a) => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                  </optgroup>
                )}
              </>
            ) : (
              assignees.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))
            )}
          </Select>
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="ticket-category">Category</Label>
          <Input
            id="ticket-category"
            defaultValue={ticket.category ?? ""}
            disabled={pending}
            placeholder="e.g. Hardware"
            onBlur={(e) => {
              const next = e.currentTarget.value.trim();
              if (next !== (ticket.category ?? "")) save({ category: next || null }, "Category saved");
            }}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="ticket-tags">Tags</Label>
          <Input
            id="ticket-tags"
            defaultValue={ticket.tags.join(", ")}
            disabled={pending}
            placeholder="Comma separated"
            onBlur={(e) => {
              const next = e.currentTarget.value.split(",").map((t) => t.trim()).filter(Boolean);
              if (next.join(",").toLowerCase() !== ticket.tags.join(",")) save({ tags: next }, "Tags saved");
            }}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
        </div>
      </Section>

      <Section title="People on this ticket">
        <PeopleOnTicket
          assignee={ticket.assignee}
          collaborators={collaborators}
          staff={assignees}
          department={ticket.team?.name ?? null}
          disabled={pending}
          onAdd={(userId) => act(() => addCollaboratorAction(ticket.number, userId), null)}
          onRemove={(person) => act(() => removeCollaboratorAction(ticket.number, person.id), person.id === currentUserId ? "removed" : null)}
        />
      </Section>

      {fields.length > 0 && (
        <Section title="Fields">
          <CustomFields fields={fields} saved={ticket.custom} assignees={assignees} disabled={pending} save={save} />
        </Section>
      )}
      </div>

      <p
        role="status"
        aria-live="polite"
        className={cn("min-h-9 px-4 pb-3 text-[0.78rem]", status?.ok === false ? "text-destructive" : "text-muted-foreground")}
      >
        {pending ? "Saving…" : status?.text}
        {!pending && status?.undo && (
          <button
            type="button"
            onClick={() => save(status.undo!, "Values put back")}
            className="press ml-2 inline-flex min-h-11 items-center rounded px-1 font-medium text-link outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0 [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
          >
            Undo
          </button>
        )}
      </p>
    </aside>
  );
}

function listLabels(labels: string[]): string {
  return labels.length <= 1 ? labels.join("") : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

/**
 * The custom fields, in chain order. Holds the values shown on screen so a
 * parent change can clear its children before the save comes back; it
 * remounts (back to the saved values) with the rest of the panel.
 */
function CustomFields({
  fields,
  saved,
  assignees,
  disabled,
  save,
}: {
  fields: SidebarField[];
  saved: Record<string, unknown>;
  assignees: { id: string; name: string }[];
  disabled: boolean;
  save: (patch: TicketPatch, message: string, undo?: TicketPatch) => void;
}) {
  const [values, setValues] = useState(saved);

  const commit = (field: SidebarField, value: unknown) => {
    const next = { ...values };
    if (value === null) delete next[field.key];
    else next[field.key] = value;
    const { values: chained, cleared } = clearInvalidChildren(fields, next);
    setValues(chained);
    if (cleared.length === 0) {
      save({ custom: { [field.key]: value } }, `${field.label} saved`);
      return;
    }
    // The server clears the same children in the same save; Undo puts all of it back.
    const labels = cleared.map((c) => fields.find((f) => f.key === c.key)?.label ?? c.key);
    const undo = { custom: { [field.key]: values[field.key] ?? null, ...Object.fromEntries(cleared.map((c) => [c.key, c.oldValue])) } };
    save({ custom: { [field.key]: value } }, `${field.label} saved. ${listLabels(labels)} ${labels.length === 1 ? "was" : "were"} cleared.`, undo);
  };

  return chainOrder(fields).map((field) => {
    const parent = parentOf(field, fields);
    const parentValue = parent ? values[parent.key] : undefined;
    const choices = parent ? optionsFor(field, fields, values) : field.options;
    const parentLabel = parent?.options.find((o) => o.value === parentValue)?.label;
    const hint = !parent ? null : !parentValue ? `Choose a ${parent.label} first` : choices.length === 0 ? `No ${field.label} for ${parentLabel}` : null;
    const hintId = `cf-${field.key}-hint`;
    return (
      <div key={field.key} className={cn("grid gap-1.5", parent && "border-l-2 border-border pl-3")}>
        <Label htmlFor={`cf-${field.key}`}>
          {field.label}
          {field.requiredToResolve ? (
            <span className="ml-1 text-[0.72rem] text-muted-foreground">(needed to resolve)</span>
          ) : field.requiredForAgents ? (
            <span className="ml-1 text-[0.72rem] text-muted-foreground">(required)</span>
          ) : null}
        </Label>
        {parent ? (
          <>
            <Select
              // A new parent value starts the child afresh.
              key={`${field.key}:${String(parentValue ?? "")}`}
              id={`cf-${field.key}`}
              defaultValue={typeof values[field.key] === "string" ? (values[field.key] as string) : ""}
              disabled={disabled || choices.length === 0}
              aria-describedby={hint ? hintId : undefined}
              onChange={(e) => commit(field, e.target.value || null)}
              className="w-full"
            >
              <option value="">Not set</option>
              {choices.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </Select>
            {hint && (
              <p id={hintId} className="text-[0.75rem] text-muted-foreground">
                {hint}
              </p>
            )}
          </>
        ) : (
          <FieldInput
            id={`cf-${field.key}`}
            def={field}
            value={values[field.key]}
            people={assignees}
            disabled={disabled}
            onCommit={(value) => commit(field, value)}
          />
        )}
      </div>
    );
  });
}
