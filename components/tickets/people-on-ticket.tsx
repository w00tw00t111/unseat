"use client";

// "People on this ticket": its assignee and the people added to it. Being
// added lets an agent from another department see the ticket, and emails
// them once. An @mention in an internal note adds people too.

import { Plus, X } from "lucide-react";
import { useId, useState } from "react";
import { Select } from "@/components/shell/form-controls";
import { cn } from "@/lib/utils";

export type TicketPerson = { id: string; name: string };

const QUIET =
  "press inline-flex min-h-11 items-center gap-1 rounded-md px-1.5 text-[0.8rem] outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8";

function Initial({ name }: { name: string }) {
  return (
    <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-secondary text-[0.72rem] font-medium text-muted-foreground">
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

export function PeopleOnTicket({
  assignee,
  collaborators,
  staff,
  department,
  disabled,
  onAdd,
  onRemove,
}: {
  assignee: TicketPerson | null;
  collaborators: TicketPerson[];
  /** Everyone who could be added (agents and admins). */
  staff: TicketPerson[];
  department: string | null;
  disabled: boolean;
  onAdd: (userId: string) => void;
  onRemove: (person: TicketPerson) => void;
}) {
  const id = useId();
  const [adding, setAdding] = useState(false);
  const onTicket = new Set([assignee?.id, ...collaborators.map((c) => c.id)]);
  const addable = staff.filter((s) => !onTicket.has(s.id));

  return (
    <div className="grid gap-2">
      {!assignee && collaborators.length === 0 ? (
        <p className="text-[0.8rem] text-muted-foreground">
          {department ? `Seen by the ${department} department and admins.` : "Seen by admins."} Add people from other departments to share it.
        </p>
      ) : (
        <ul aria-label="People on this ticket" className="grid gap-1">
          {assignee && (
            <li className="flex min-h-9 items-center gap-2.5">
              <Initial name={assignee.name} />
              <span className="min-w-0 flex-1 truncate text-[0.85rem]">{assignee.name}</span>
              <span className="text-[0.72rem] text-muted-foreground">Assignee</span>
            </li>
          )}
          {collaborators.map((person) => (
            <li key={person.id} className="flex min-h-9 items-center gap-2.5">
              <Initial name={person.name} />
              <span className="min-w-0 flex-1 truncate text-[0.85rem]">{person.name}</span>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onRemove(person)}
                aria-label={`Remove ${person.name}`}
                className={cn(QUIET, "justify-center text-muted-foreground min-w-11 sm:min-w-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground")}
              >
                <X aria-hidden className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {adding ? (
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const userId = String(new FormData(e.currentTarget).get("person") ?? "");
            if (!userId) return;
            onAdd(userId);
            setAdding(false);
          }}
        >
          <label htmlFor={`${id}-person`} className="sr-only">
            Person to add
          </label>
          <Select id={`${id}-person`} name="person" defaultValue="" disabled={disabled} autoFocus>
            <option value="" disabled>
              Choose someone
            </option>
            {addable.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </Select>
          <p className="text-[0.75rem] text-muted-foreground">They&apos;ll see this ticket and get one email about it.</p>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={disabled}
              className="press inline-flex h-11 flex-1 items-center justify-center rounded-lg bg-primary px-3 text-[0.82rem] font-medium text-primary-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-primary/85"
            >
              Add person
            </button>
            <button
              type="button"
              onClick={() => setAdding(false)}
              className="press inline-flex h-11 items-center justify-center rounded-lg border bg-card px-3 text-[0.82rem] outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        addable.length > 0 && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => setAdding(true)}
            className={cn(QUIET, "-ml-1.5 self-start font-medium text-link [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary")}
          >
            <Plus aria-hidden className="size-3.5" />
            Add people
          </button>
        )
      )}
    </div>
  );
}
