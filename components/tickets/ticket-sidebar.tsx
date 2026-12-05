"use client";

// The ticket's right-hand panel: requester, then every field. Each change is
// saved on its own as soon as it's made (one service call, one event), and
// a short status line says whether it worked.
//
// The inputs are uncontrolled, so a choice shows at once while it saves.
// They remount whenever the saved ticket changes (or a save fails), which
// puts the saved values back without any syncing code.

import { UserRound } from "lucide-react";
import { useState, useTransition } from "react";
import { updateTicketAction, type TicketPatch } from "@/app/(app)/tickets/[number]/actions";
import { FieldInput } from "@/components/fields/field-input";
import { Input, Label, Select } from "@/components/shell/form-controls";
import type { FieldDefForSchema } from "@/lib/fields/schema";
import type { TicketDto } from "@/lib/services/tickets";
import { cn } from "@/lib/utils";
import { PRIORITY_LABEL, STATUS_LABEL } from "./chips";

export type SidebarField = FieldDefForSchema & {
  description: string | null;
  requiredToResolve: boolean;
  requiredForAgents: boolean;
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-b px-4 py-4 last:border-b-0">
      <h2 className="mb-3 text-[0.72rem] font-medium tracking-wide text-muted-foreground uppercase">{title}</h2>
      <div className="grid gap-3">{children}</div>
    </section>
  );
}

export function TicketSidebar({
  ticket,
  fields,
  assignees,
  currentUserId,
}: {
  ticket: TicketDto;
  fields: SidebarField[];
  assignees: { id: string; name: string }[];
  currentUserId: string;
}) {
  const [pending, start] = useTransition();
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [failures, setFailures] = useState(0);

  const save = (patch: TicketPatch, message: string) =>
    start(async () => {
      const result = await updateTicketAction(ticket.number, patch, message);
      setStatus({ ok: result.ok, text: result.message });
      if (!result.ok) setFailures((n) => n + 1);
    });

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
            {assignees.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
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

      {fields.length > 0 && (
        <Section title="Fields">
          {fields.map((field) => (
            <div key={field.key} className="grid gap-1.5">
              <Label htmlFor={`cf-${field.key}`}>
                {field.label}
                {field.requiredToResolve ? (
                  <span className="ml-1 text-[0.72rem] text-muted-foreground">(needed to resolve)</span>
                ) : field.requiredForAgents ? (
                  <span className="ml-1 text-[0.72rem] text-muted-foreground">(required)</span>
                ) : null}
              </Label>
              <FieldInput
                id={`cf-${field.key}`}
                def={field}
                value={ticket.custom[field.key]}
                people={assignees}
                disabled={pending}
                onCommit={(value) => save({ custom: { [field.key]: value } }, `${field.label} saved`)}
              />
            </div>
          ))}
        </Section>
      )}
      </div>

      <p
        role="status"
        aria-live="polite"
        className={cn("min-h-9 px-4 pb-3 text-[0.78rem]", status?.ok === false ? "text-destructive" : "text-muted-foreground")}
      >
        {pending ? "Saving…" : status?.text}
      </p>
    </aside>
  );
}
