// /tickets: the inbox. A saved view (the sidebar lists them), the filter bar,
// then the tickets.
//
// All state is in the URL, so every list can be bookmarked or shared:
// - view: a saved view's id, or "all" for no view. With no view in the URL,
//   the person's default view opens (or their first visible one).
// - q: the filters, as conditions in the workflow format (base64url JSON).
//   Without q, a view shows its own conditions. With q, the list shows q,
//   and if q differs from the view, the bar says "Modified".
// - search: free text, narrowing whatever the view and filters show.
// - cursor: the page.
// - left + why: a ticket the agent just moved out of their departments
//   (why=moved) or took themselves off (why=removed); says where it went.
// Older links still work: view=mine|unassigned|open|ai_resolved, a plain-text
// q, and status, priority, assignee, sla and cf.<key> become filters.

import { AlertTriangle, ListChecks, Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import {
  BUILTIN_VIEW_IDS,
  canonical,
  decodeFilters,
  EMPTY,
  fromLegacyParams,
  hasFilters,
} from "@/components/tickets/filter-state";
import {
  TicketFilters,
  type FilterField,
} from "@/components/tickets/ticket-filters";
import { MergeSelectionProvider } from "@/components/tickets/merge/merge-selection";
import { TicketList } from "@/components/tickets/ticket-list";
import { ViewBar } from "@/components/tickets/view-bar";
import { defaultViewId } from "@/components/views/view-format";
import { ViewsMenu } from "@/components/views/views-menu";
import { loadViewsMenu } from "@/components/views/views-menu-data";
import { can } from "@/lib/auth/can";
import { requireStaff } from "@/lib/auth/session";
import { TICKET_PRIORITIES, TICKET_STATUSES } from "@/lib/db/schema/enums";
import { ValidationFailed } from "@/lib/errors";
import * as teams from "@/lib/services/teams";
import * as tickets from "@/lib/services/tickets";
import * as views from "@/lib/services/views";
import { getSetting } from "@/lib/settings";
import { buildFieldCatalog, type Conditions } from "@/lib/workflows/conditions";

export const metadata: Metadata = { title: "Inbox" };

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

// The page renders once per request (instant = false), so "now" is the request time.
const requestTime = () => Date.now();

const one = (value: string | string[] | undefined) =>
  typeof value === "string" ? value : "";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function TicketsPage({
  searchParams,
}: PageProps<"/tickets">) {
  await connection();
  const { actor } = await requireStaff();
  const params = await searchParams;

  const [fields, assignees, org, myViews, departments, teamNodes] =
    await Promise.all([
      tickets.activeTicketFields(),
      tickets.listAssignees(actor),
      getSetting("org"),
      views.listViews(actor),
      teams.listTeams(actor),
      teams.loadTeamNodes(),
    ]);

  // Which saved view the list starts from.
  const viewParam = one(params.view);
  const legacyId = BUILTIN_VIEW_IDS[viewParam as keyof typeof BUILTIN_VIEW_IDS];
  let notice = "";
  let base: Conditions = EMPTY;
  let view: views.ViewDto | undefined;
  if (UUID.test(viewParam) || legacyId) {
    view = myViews.find((v) => v.id === (legacyId ?? viewParam));
    if (!view && UUID.test(viewParam))
      notice =
        "That view was deleted, or isn't shared with you. Showing every ticket.";
  } else if (viewParam === "ai_resolved") {
    base = { all: [{ field: "resolved_by", op: "eq", value: "ai" }] };
  } else if (viewParam !== "all") {
    const fallback = defaultViewId(myViews);
    view = myViews.find((v) => v.id === fallback);
  }
  if (view) base = view.conditions;

  // The filters: q, or (for older links) the separate filter parameters on top of the view.
  const rawQ = one(params.q);
  const decoded = decodeFilters(rawQ);
  const search = (one(params.search) || (decoded ? "" : rawQ)).slice(0, 200);
  const custom: Record<string, string> = {};
  for (const field of fields) {
    const value = one(params[`cf.${field.key}`]);
    if (value) custom[field.key] = value;
  }
  const conditions =
    decoded ??
    fromLegacyParams(
      base,
      {
        status: one(params.status),
        priority: one(params.priority),
        assignee: one(params.assignee),
        sla: one(params.sla),
        custom,
      },
      {
        statuses: TICKET_STATUSES,
        priorities: TICKET_PRIORITIES,
        customTypes: Object.fromEntries(fields.map((f) => [f.key, f.type])),
      },
    );
  const modified = Boolean(view) && canonical(conditions) !== canonical(base);
  // Phones have no sidebar: a menu of the same views (with counts) sits above the list.
  const menu = await loadViewsMenu(actor, view?.id ?? "all");
  const cursor = one(params.cursor) || undefined;
  const leftNumber = Number(one(params.left));
  const left =
    Number.isSafeInteger(leftNumber) && leftNumber > 0
      ? one(params.why) === "removed"
        ? `You're off ticket #${leftNumber}, so it's no longer in your list.`
        : `Ticket #${leftNumber} moved to a department you don't see, so it's no longer in your list.`
      : "";

  // A view with no edits lists by its id (so its own sort and archived-field
  // warning apply); anything else lists by the conditions themselves.
  const viewSort =
    view?.sort.by || view?.sort.dir
      ? { by: view.sort.by ?? "created_at", dir: view.sort.dir ?? "desc" }
      : undefined;
  const listInput = { search: search || undefined, cursor, limit: 50 };
  let issues: Record<string, string> = {};
  let page: tickets.TicketListPage;
  try {
    page = await tickets.list(
      actor,
      view && !modified
        ? { ...listInput, viewId: view.id }
        : hasFilters(conditions)
          ? { ...listInput, conditions, sort: viewSort }
          : listInput,
    );
  } catch (err) {
    // A hand-edited or outdated link: say what's wrong and show every ticket.
    if (!(err instanceof ValidationFailed) || cursor) throw err;
    issues = Object.fromEntries(
      Object.entries(err.issues).map(([key, message]) => [
        key.replace(/^conditions\./, ""),
        message,
      ]),
    );
    notice = `These filters can't be used: ${Object.values(err.issues)[0] ?? err.message} Fix them under Filters, or clear them.`;
    page = await tickets.list(actor, listInput);
  }

  // Quick filters for fields with a fixed set of values (Rule 7); every
  // other field is under "+ Filter".
  const filterFields: FilterField[] = fields.flatMap((f): FilterField[] => {
    if (f.type === "dropdown" || f.type === "multiselect")
      return [
        {
          key: f.key,
          label: f.label,
          type: f.type,
          options: f.options,
          dependsOn: f.dependsOn,
        },
      ];
    if (f.type === "checkbox") {
      return [
        {
          key: f.key,
          label: f.label,
          type: "checkbox",
          options: [
            { value: "true", label: "Yes" },
            { value: "false", label: "No" },
          ],
        },
      ];
    }
    if (f.type === "agent")
      return [
        {
          key: f.key,
          label: f.label,
          type: "agent",
          options: assignees.map((a) => ({ value: a.id, label: a.name })),
        },
      ];
    return [];
  });
  const catalog = Object.values(
    buildFieldCatalog(
      fields.map((f) => ({
        key: f.key,
        label: f.label,
        type: f.type,
        options: f.options,
      })),
      teamNodes,
    ),
  );

  const keep = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (
      !["cursor", "left", "why"].includes(key) &&
      typeof value === "string" &&
      value
    )
      keep.set(key, value);
  }
  const moreHref = page.nextCursor
    ? `/tickets?${new URLSearchParams([...keep, ["cursor", page.nextCursor]])}`
    : null;
  const title =
    view?.name ?? (viewParam === "ai_resolved" ? "AI-resolved" : "All tickets");
  const filtered = hasFilters(conditions) || Boolean(search);
  const emptyText = filtered
    ? "No tickets match. Try fewer filters."
    : view
      ? "No tickets in this view right now."
      : "No tickets yet. Email your support address to create one.";

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
      <ViewsMenu
        views={menu.views}
        activeId={menu.activeId}
        className="mb-3 w-full sm:hidden"
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="text-2xl">{title}</h1>
        {view?.visibility === "shared" && (
          <span className="inline-flex items-center gap-1 text-[0.78rem] text-muted-foreground">
            <Users aria-hidden className="size-3.5" />
            Shared view
          </span>
        )}
        <Link
          href="/runbooks/new"
          className="press ml-auto inline-flex h-11 items-center gap-1.5 rounded-lg border bg-card px-3 text-[0.82rem] font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary"
        >
          <ListChecks aria-hidden className="size-4" />
          New runbook
        </Link>
      </div>

      {left && (
        <p role="status" className="mt-2 text-[0.85rem] text-muted-foreground">
          {left}
        </p>
      )}

      {(notice || page.archivedFields.length > 0) && (
        <div
          role="note"
          className="mt-3 grid gap-1 rounded-lg border border-warning/30 bg-warning-soft/60 px-3 py-2 text-[0.82rem]"
        >
          {notice && (
            <p className="flex items-start gap-1.5">
              <AlertTriangle
                aria-hidden
                className="mt-0.5 size-3.5 shrink-0 text-warning"
              />
              {notice}
            </p>
          )}
          {page.archivedFields.map((f) => (
            <p key={f.field} className="flex items-start gap-1.5">
              <AlertTriangle
                aria-hidden
                className="mt-0.5 size-3.5 shrink-0 text-warning"
              />
              Uses {f.label}, which was archived. That filter matches nothing
              until the field is restored.
            </p>
          ))}
        </div>
      )}

      <div className="mt-3">
        <ViewBar
          view={
            view
              ? {
                  id: view.id,
                  name: view.name,
                  shared: view.visibility === "shared",
                  canEdit: view.canEdit,
                  sort: view.sort,
                }
              : null
          }
          modified={modified}
          filtered={hasFilters(conditions)}
          conditions={conditions}
          canShare={actor.role === "admin"}
        />
      </div>

      <div className="mt-2">
        <TicketFilters
          // Fresh controls whenever the URL's filters change (back button included).
          key={`${view?.id ?? viewParam}:${canonical(conditions)}:${search}`}
          conditions={conditions}
          search={search}
          view={view?.id ?? "all"}
          fields={filterFields}
          assignees={assignees}
          departments={departments.map((d) => ({
            id: d.id,
            name: d.name,
            depth: d.depth,
          }))}
          catalog={catalog}
          issues={issues}
        />
      </div>

      <section aria-label={`${title} tickets`} className="mt-4">
        <MergeSelectionProvider>
          <TicketList
            tickets={page.items}
            now={requestTime()}
            timeZone={org.timezone}
            emptyText={emptyText}
            selectable={can(actor, "ticket.merge")}
          />
        </MergeSelectionProvider>
        {(moreHref || cursor) && (
          <div className="mt-3 flex items-center justify-between gap-3 text-[0.82rem]">
            {cursor ? (
              <Link
                href={`/tickets?${keep}`}
                className="inline-flex h-11 items-center rounded px-1 text-link underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-auto [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
              >
                Back to the first page
              </Link>
            ) : (
              <span />
            )}
            {moreHref && (
              <Link
                href={moreHref}
                className="press inline-flex h-11 items-center rounded-lg border bg-card px-3.5 font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-9 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-secondary"
              >
                Show more tickets
              </Link>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
