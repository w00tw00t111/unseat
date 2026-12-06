// The inbox rows. A list of links, not a table: on a phone each row stacks
// into two lines, and the whole row is one tap target.
// No entrance animation: agents open the inbox dozens of times a day.

import { Inbox } from "lucide-react";
import Link from "next/link";
import type { TicketDto } from "@/lib/services/tickets";
import { cn } from "@/lib/utils";
import { AiBadge, Chip, PriorityChip, StatusChip } from "./chips";
import { fullDate, timeAgo } from "./format";
import { MergeCheckbox } from "./merge/merge-selection";
import { SlaCell } from "./sla-chip";

export function TicketList({
  tickets,
  now,
  timeZone,
  emptyText,
  selectable = false,
}: {
  tickets: TicketDto[];
  now: number;
  timeZone: string;
  emptyText: string;
  /** Show a merge checkbox on each row (inside MergeSelectionProvider). */
  selectable?: boolean;
}) {
  if (tickets.length === 0) {
    return (
      <div className="grid place-items-center rounded-xl border border-dashed bg-card px-6 py-16 text-center">
        <Inbox aria-hidden className="size-6 text-muted-foreground" />
        <p className="mt-3 text-sm font-medium">No tickets here</p>
        <p className="mt-1 max-w-sm text-[0.82rem] text-muted-foreground">
          {emptyText}
        </p>
      </div>
    );
  }

  return (
    <ul
      className="overflow-hidden rounded-xl border bg-card"
      aria-label="Tickets"
    >
      {tickets.map((ticket) => (
        <li
          key={ticket.number}
          className="flex items-center border-b last:border-b-0"
        >
          {/* Only inside the inbox's merge selection; renders nothing elsewhere. */}
          {selectable && (
            <MergeCheckbox
              number={ticket.number}
              subject={ticket.subject}
              createdAt={ticket.createdAt}
              mergeable={!ticket.merged && ticket.status !== "closed"}
            />
          )}
          <Link
            href={`/tickets/${ticket.number}`}
            className={cn(
              "grid min-h-14 min-w-0 flex-1 grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 px-4 py-2.5 outline-none focus-visible:bg-secondary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              "sm:grid-cols-[3.5rem_minmax(0,1fr)_6rem_5.5rem_6rem_8rem_3.5rem] sm:gap-y-0",
              "transition-colors duration-150 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary/60",
            )}
          >
            <span className="order-2 font-mono text-[0.75rem] text-muted-foreground sm:order-none">
              #{ticket.number}
              {/* On phones the time sits here; on wider screens it has its own column. */}
              <span className="font-sans sm:hidden">
                {" "}
                · {timeAgo(ticket.updatedAt, now)}
              </span>
            </span>

            <span className="order-1 col-span-2 min-w-0 sm:order-none sm:col-span-1">
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className={cn(
                    "truncate text-[0.9rem]",
                    ticket.status === "new" ? "font-semibold" : "font-medium",
                  )}
                >
                  {ticket.subject}
                </span>
                {ticket.resolvedBy === "ai" && <AiBadge label="AI resolved" />}
              </span>
              <span className="block truncate text-[0.78rem] text-muted-foreground">
                {ticket.requester.name}
                <span className="hidden sm:inline">
                  {" "}
                  · {ticket.requester.email}
                </span>
              </span>
            </span>

            <span className="order-3 flex items-center gap-1.5 justify-self-end sm:order-none sm:justify-self-start">
              <StatusChip status={ticket.status} />
              {ticket.merged && (
                <Chip className="text-muted-foreground">Merged</Chip>
              )}
              <PriorityChip priority={ticket.priority} className="sm:hidden" />
              {/* Phones only show the SLA when it needs attention. */}
              {(ticket.sla.tone === "warning" ||
                (ticket.sla.tone === "breached" && ticket.sla.next)) && (
                <span className="text-[0.75rem] sm:hidden">
                  <SlaCell sla={ticket.sla} timeZone={timeZone} />
                </span>
              )}
            </span>
            <span className="hidden sm:block">
              <PriorityChip priority={ticket.priority} />
            </span>
            <span className="hidden text-[0.8rem] sm:block">
              <SlaCell sla={ticket.sla} timeZone={timeZone} />
            </span>
            <span className="hidden truncate text-[0.82rem] text-muted-foreground sm:block">
              {ticket.assignee?.name ?? "Unassigned"}
            </span>
            <time
              dateTime={ticket.updatedAt}
              title={fullDate(ticket.updatedAt, timeZone)}
              className="hidden justify-self-end text-[0.75rem] tabular-nums text-muted-foreground sm:block"
            >
              {timeAgo(ticket.updatedAt, now)}
            </time>
          </Link>
        </li>
      ))}
    </ul>
  );
}
