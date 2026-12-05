// /tickets: the inbox. Saved views across the top, filters below, newest first.
// All state is in the URL (view, q, status, priority, assignee, sla, cf.<key>,
// cursor), so every view can be bookmarked or shared.

import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { TicketFilters, type FilterValues } from "@/components/tickets/ticket-filters";
import { TicketList } from "@/components/tickets/ticket-list";
import { requireStaff } from "@/lib/auth/session";
import { TICKET_PRIORITIES, TICKET_STATUSES } from "@/lib/db/schema/enums";
import * as tickets from "@/lib/services/tickets";
import { getSetting } from "@/lib/settings";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Inbox" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

const VIEWS = [
  { id: "mine", label: "Mine", empty: "Nothing assigned to you is waiting. Pick something from Unassigned." },
  { id: "unassigned", label: "Unassigned", empty: "Every open ticket has an owner." },
  { id: "open", label: "All open", empty: "No open tickets. New email lands here." },
  { id: "ai_resolved", label: "AI-resolved", empty: "Tickets the AI answered and resolved on its own show up here." },
  { id: "all", label: "All", empty: "No tickets yet. Email your support address to create one." },
] as const;

type ViewId = (typeof VIEWS)[number]["id"];

// The page renders once per request (instant = false), so "now" is the request time.
const requestTime = () => Date.now();

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");

export default async function TicketsPage({ searchParams }: PageProps<"/tickets">) {
  await connection();
  const { actor } = await requireStaff();
  const params = await searchParams;

  const view: ViewId = VIEWS.some((v) => v.id === params.view) ? (params.view as ViewId) : "open";
  const status = one(params.status);
  const priority = one(params.priority);
  const assignee = one(params.assignee);
  const sla = (tickets.SLA_FILTERS as readonly string[]).includes(one(params.sla)) ? one(params.sla) : "";
  const q = one(params.q).slice(0, 200);
  const cursor = one(params.cursor) || undefined;

  const [fields, assignees, org] = await Promise.all([
    tickets.activeTicketFields(),
    tickets.listAssignees(actor),
    getSetting("org"),
  ]);
  // Fields with a fixed set of values get an inbox filter each (Rule 7).
  // Free-form fields (text, numbers, dates, links) are filterable through
  // the service and API, but get no control here, to keep the bar short.
  const filterFields = fields.flatMap((f) => {
    if (f.type === "dropdown" || f.type === "multiselect") return [{ key: f.key, label: f.label, options: f.options }];
    if (f.type === "checkbox") {
      return [{ key: f.key, label: f.label, options: [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] }];
    }
    if (f.type === "agent") return [{ key: f.key, label: f.label, options: assignees.map((a) => ({ value: a.id, label: a.name })) }];
    return [];
  });
  const custom: Record<string, string> = {};
  for (const field of filterFields) {
    const value = one(params[`cf.${field.key}`]);
    if (value) custom[field.key] = value;
  }

  const page = await tickets.list(actor, {
    view,
    status: (TICKET_STATUSES as readonly string[]).includes(status) ? [status as (typeof TICKET_STATUSES)[number]] : undefined,
    priority: (TICKET_PRIORITIES as readonly string[]).includes(priority) ? [priority as (typeof TICKET_PRIORITIES)[number]] : undefined,
    assigneeId: assignee === "none" ? null : assignees.some((a) => a.id === assignee) ? assignee : undefined,
    search: q || undefined,
    sla: (sla || undefined) as (typeof tickets.SLA_FILTERS)[number] | undefined,
    custom: Object.keys(custom).length ? custom : undefined,
    cursor,
    limit: 50,
  });

  const values: FilterValues = { view, q, status, priority, assignee, sla, custom };
  const keep = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (key !== "cursor" && typeof value === "string" && value) keep.set(key, value);
  }
  const moreHref = page.nextCursor ? `/tickets?${new URLSearchParams([...keep, ["cursor", page.nextCursor]])}` : null;
  const viewMeta = VIEWS.find((v) => v.id === view)!;

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
      <h1 className="text-2xl">Inbox</h1>

      <nav aria-label="Saved views" className="mt-4 -mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <ul className="flex gap-1 border-b">
          {VIEWS.map((v) => (
            <li key={v.id}>
              <Link
                href={`/tickets?view=${v.id}`}
                aria-current={v.id === view ? "page" : undefined}
                className={cn(
                  "relative inline-flex h-11 items-center px-3 text-[0.85rem] whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  v.id === view
                    ? "font-medium text-foreground after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-foreground"
                    : "text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
                )}
              >
                {v.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <div className="mt-4">
        <TicketFilters values={values} fields={filterFields} assignees={assignees} />
      </div>

      <section aria-label={`${viewMeta.label} tickets`} className="mt-4">
        <TicketList tickets={page.items} now={requestTime()} timeZone={org.timezone} emptyText={viewMeta.empty} />
        {(moreHref || cursor) && (
          <div className="mt-3 flex items-center justify-between gap-3 text-[0.82rem]">
            {cursor ? (
              <Link href={`/tickets?${keep}`} className="inline-flex h-11 items-center rounded px-1 text-link underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-auto [@media(hover:hover)_and_(pointer:fine)]:hover:underline">
                Back to newest
              </Link>
            ) : (
              <span />
            )}
            {moreHref && (
              <Link
                href={moreHref}
                className="press inline-flex h-11 items-center rounded-lg border bg-card px-3.5 font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary"
              >
                Show older tickets
              </Link>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
