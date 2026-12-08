// /tickets/[number]: work one ticket from new to resolved on one page.
// Header (subject, chips, AI summary), the timeline with the reply box under
// it, and the fields on the right (below the timeline on phones).

import { ArrowLeft, Hourglass, ListChecks } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ApprovalCard } from "@/components/runbooks/approval-card";
import { RunbookPanel, dueLabel } from "@/components/runbooks/runbook-panel";
import {
  AiBadge,
  Chip,
  PriorityChip,
  StatusChip,
} from "@/components/tickets/chips";
import { fullDate } from "@/components/tickets/format";
import { PresenceEye, PresenceProvider } from "@/components/tickets/presence";
import { ReplyBox } from "@/components/tickets/reply-box";
import { SlaChip } from "@/components/tickets/sla-chip";
import { ResolveButton } from "@/components/tickets/resolve-button";
import { TicketShortcuts } from "@/components/tickets/shortcuts";
import { ThreadSummary } from "@/components/tickets/thread-summary";
import { SuggestionBanner } from "@/components/tickets/suggestions/suggestion-banner";
import {
  TicketSidebar,
  type SidebarField,
} from "@/components/tickets/ticket-sidebar";
import { Timeline } from "@/components/tickets/timeline";
import { LinksPanel } from "@/components/tickets/links-panel";
import { RecipientsPanel } from "@/components/tickets/recipients-panel";
import { MergedBanner } from "@/components/tickets/merge/merged-banner";
import { TicketMoreMenu } from "@/components/tickets/ticket-more-menu";
import { SplitProvider } from "@/components/tickets/split/split-context";
import { can } from "@/lib/auth/can";
import { requireStaff } from "@/lib/auth/session";
import { NotFound } from "@/lib/errors";
import { formatFieldValue } from "@/lib/fields/schema";
import * as ai from "@/lib/services/ai";
import * as attachments from "@/lib/services/attachments";
import * as collaborators from "@/lib/services/collaborators";
import * as recipients from "@/lib/services/recipients";
import * as runbooks from "@/lib/services/runbooks";
import * as teams from "@/lib/services/teams";
import * as ticketLinks from "@/lib/services/ticket-links";
import * as ticketTeams from "@/lib/services/ticket-teams";
import * as mergeRead from "@/lib/services/ticket-merge-read";
import * as tickets from "@/lib/services/tickets";
import * as suggestions from "@/lib/services/suggestions";
import { getSetting } from "@/lib/settings";

// Reads the database on every request (docs/decisions.md D30).
export const instant = false;

function parseNumber(raw: string): number | null {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export async function generateMetadata({
  params,
}: PageProps<"/tickets/[number]">): Promise<Metadata> {
  const { number } = await params;
  return { title: `Ticket #${number}` };
}

export default async function TicketPage({
  params,
}: PageProps<"/tickets/[number]">) {
  await connection();
  const { actor, user } = await requireStaff();
  const number = parseNumber((await params).number);
  if (!number) notFound();

  let ticket: tickets.TicketDetailDto;
  try {
    ticket = await tickets.get(actor, { number });
  } catch (err) {
    if (err instanceof NotFound) notFound();
    throw err;
  }
  const [
    items,
    defs,
    assignees,
    org,
    aiStatus,
    departments,
    keepsAccess,
    people,
    runbook,
  ] = await Promise.all([
    tickets.timeline(actor, { number }),
    tickets.activeTicketFields(),
    // The ticket department's members first.
    tickets.listAssignees(actor, { teamId: ticket.team?.id }),
    getSetting("org"),
    ai.getAiStatus(),
    teams.listTeams(actor),
    // Which departments the agent could move it to and still see it (the move warning).
    ticketTeams.teamsKeepingAccess(actor, { number }),
    collaborators.listCollaborators(actor, { number }),
    // A runbook ticket shows its Runbook panel; a task shows which runbook it belongs to.
    runbooks.contextFor(actor, { number }),
  ]);
  // Links and extra reply recipients (sidebar panels, v1.3).
  const [links, extraRecipients] = await Promise.all([
    ticketLinks.listLinks(actor, { number }),
    recipients.listRecipients(actor, { number }),
  ]);
  // A merged ticket is read-only: its conversation and links live on the primary.
  const isMerged =
    ticket.merged ||
    links.some((l) => l.type === "merged_into" && l.direction === "outgoing");
  // Merge (v1.3): the merged ticket's banner, and "from #102" on messages a merge moved here.
  const [mergeState, mergedFrom] = await Promise.all([
    mergeRead.mergeStatus(actor, { number }),
    mergeRead.messageOrigins(actor, { number }),
  ]);
  // Merge needs the right, and an open ticket that isn't merged or part of a runbook (the service refuses the rest too).
  const canMerge =
    !isMerged &&
    !runbook &&
    ticket.status !== "closed" &&
    can(actor, "ticket.merge");
  const task = runbook?.role === "task" ? runbook : null;
  // Open AI merge, link and split suggestions for the banner (empty for people who can't approve).
  const openSuggestions = await suggestions.suggestions(actor, { number });
  const timeZone = org.timezone;

  const fields: SidebarField[] = defs.map((d) => ({
    key: d.key,
    label: d.label,
    type: d.type,
    options: d.options,
    dependsOn: d.dependsOn,
    description: d.description,
    requiredToResolve: d.requiredToResolve,
    requiredForAgents: d.requiredForAgents,
  }));
  const names = Object.fromEntries(assignees.map((a) => [a.id, a.name]));
  const customChips = fields
    .map((f) => ({ field: f, text: formatFieldValue(f, ticket.custom[f.key]) }))
    .filter((c) => c.text);
  const resolved = ticket.status === "resolved" || ticket.status === "closed";
  // A running runbook resolves itself when its last task is done, and a
  // request is started or cancelled: neither is resolved by hand.
  const resolvesItself =
    runbook?.role === "runbook" &&
    (runbook.runbook.state === "active" ||
      runbook.runbook.state === "requested");
  // An open approval task closes through Approve or Reject (the card below), not Resolve.
  const handResolve = !resolvesItself && !(task?.isApproval && !resolved);
  // Split and clone (v1.3): never on a merged ticket or a runbook (or its
  // tasks); split also not on a closed one. The services refuse these too.
  const copyable = !isMerged && !runbook;
  const canSplit =
    copyable && ticket.status !== "closed" && can(actor, "ticket.split");
  const canClone = copyable && can(actor, "ticket.clone");
  const firstMessageId = items.find((i) => i.kind === "message")?.id ?? null;
  // The newest message on screen: presence reports anything written after it.
  const seenMessageId =
    items.reduce<{ id: string; createdAt: string } | null>(
      (newest, i) =>
        i.kind === "message" && (!newest || i.createdAt >= newest.createdAt)
          ? i
          : newest,
      null,
    )?.id ?? null;
  // How often an open ticket checks who else is here (shorter in tests).
  const presenceIntervalMs = Number(process.env.PRESENCE_INTERVAL_MS) || 10_000;

  return (
    <SplitProvider
      number={ticket.number}
      firstMessageId={firstMessageId}
      enabled={canSplit}
    >
      <PresenceProvider
        number={ticket.number}
        seenMessageId={seenMessageId}
        intervalMs={presenceIntervalMs}
      >
        <div className="mx-auto w-full max-w-6xl px-4 py-5 sm:px-6 sm:py-6">
          <Link
            href="/tickets"
            className="press -ml-1 inline-flex h-11 items-center gap-1 rounded-md px-1 text-[0.82rem] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8 [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
          >
            <ArrowLeft aria-hidden className="size-4" />
            Back to inbox
          </Link>

          <header className="mt-2 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              {task && (
                <p className="mb-1 flex items-center gap-1.5 text-[0.82rem] text-muted-foreground">
                  <ListChecks aria-hidden className="size-3.5" />
                  Task of{" "}
                  <Link
                    href={`/tickets/${task.runbookNumber}`}
                    className="font-medium text-link underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
                  >
                    runbook #{task.runbookNumber}
                  </Link>
                  <span aria-hidden>·</span>
                  {task.kind === "onboarding"
                    ? "Onboarding"
                    : "Offboarding"}{" "}
                  {task.personName}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <p className="font-mono text-[0.78rem] text-muted-foreground">
                  #{ticket.number} · opened{" "}
                  {fullDate(ticket.createdAt, timeZone)}
                </p>
                <PresenceEye />
              </div>
              <h1 className="mt-1 text-xl break-words sm:text-2xl">
                {ticket.subject}
              </h1>
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                <StatusChip status={ticket.status} />
                <PriorityChip priority={ticket.priority} />
                {task?.blocked && (
                  <Chip className="text-muted-foreground">
                    <Hourglass aria-hidden className="size-3" />
                    Waiting on other tasks
                  </Chip>
                )}
                {task?.dueAt && (
                  <Chip
                    className={
                      task.overdue
                        ? "border-destructive/40 text-destructive"
                        : undefined
                    }
                    title={fullDate(task.dueAt, timeZone)}
                  >
                    {task.overdue ? "Overdue, was due" : "Due"}{" "}
                    {dueLabel(task.dueAt, timeZone)}
                  </Chip>
                )}
                <SlaChip
                  sla={ticket.sla}
                  timeZone={timeZone}
                  policyName={ticket.slaPolicyName}
                />
                {ticket.resolvedBy === "ai" && <AiBadge label="AI resolved" />}
                {ticket.category && <Chip>{ticket.category}</Chip>}
                {customChips.map(({ field, text }) => (
                  <Chip key={field.key} title={field.label}>
                    <span className="text-muted-foreground">
                      {field.label}:
                    </span>{" "}
                    {text}
                  </Chip>
                ))}
                {ticket.tags.map((tag) => (
                  <Chip key={tag} className="text-muted-foreground">
                    #{tag}
                  </Chip>
                ))}
              </div>
            </div>
            <div className="flex items-start gap-2">
              {handResolve && !isMerged && (
                <ResolveButton number={ticket.number} resolved={resolved} />
              )}
              <TicketMoreMenu
                number={ticket.number}
                canLink={!isMerged}
                canClone={canClone}
                canMerge={canMerge}
              />
            </div>
          </header>

          <MergedBanner
            number={ticket.number}
            status={mergeState}
            timeZone={timeZone}
          />

          <ThreadSummary
            number={ticket.number}
            stored={ticket.summary}
            aiConnected={aiStatus.connected}
          />

          <SuggestionBanner
            number={ticket.number}
            suggestions={openSuggestions}
            timeZone={timeZone}
          />

          {task?.isApproval && <ApprovalCard number={ticket.number} />}

          {runbook?.role === "runbook" && (
            <RunbookPanel
              runbook={runbook.runbook}
              timeZone={timeZone}
              canChange={can(actor, "runbook.update")}
            />
          )}

          <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
            <div className="min-w-0">
              <Timeline
                items={items}
                ctx={{
                  fields,
                  people: names,
                  requesterName: ticket.requester.name,
                  timeZone,
                  isAdmin: user.role === "admin",
                  mergedFrom,
                }}
              />
              {/* A merged ticket takes no replies or notes: they belong on the ticket it was merged into. */}
              {!isMerged && (
                <>
                  <div className="mt-3">
                    <ReplyBox
                      number={ticket.number}
                      requesterName={ticket.requester.name}
                      draft={ticket.draft}
                      aiConnected={aiStatus.connected}
                      uploadMode={attachments.uploadMode()}
                      notesOnly={Boolean(task)}
                      canned={{
                        isAdmin: user.role === "admin",
                        departments: departments.map((d) => ({ id: d.id, label: d.label })),
                      }}
                    />
                  </div>
                  <div className="mt-3 hidden sm:block">
                    <TicketShortcuts
                      number={ticket.number}
                      resolved={resolved}
                      notesOnly={Boolean(task)}
                      canResolve={handResolve}
                    />
                  </div>
                </>
              )}
            </div>
            <div className="min-w-0 lg:sticky lg:top-6 lg:self-start">
              {/* Fields are read-only on a merged ticket: a disabled fieldset locks every control in it. */}
              <fieldset
                disabled={isMerged}
                className="contents [&_:disabled]:cursor-not-allowed [&_button:disabled]:opacity-50 [&_input:is([type=checkbox],[type=radio]):disabled]:opacity-50"
              >
                <TicketSidebar
                  ticket={ticket}
                  fields={fields}
                  assignees={assignees}
                  currentUserId={user.id}
                  departments={departments.map((d) => ({
                    id: d.id,
                    name: d.name,
                    label: d.label,
                    depth: d.depth,
                  }))}
                  keepsAccess={keepsAccess}
                  collaborators={people.map((p) => ({
                    id: p.id,
                    name: p.name,
                  }))}
                />
              </fieldset>
              <div className="mt-3 grid min-w-0 grid-cols-1 gap-3">
                {/* A runbook task never emails anyone, so it has no reply recipients. */}
                {!task && (
                  <RecipientsPanel
                    number={ticket.number}
                    requester={{
                      name: ticket.requester.name,
                      email: ticket.requester.email,
                    }}
                    recipients={extraRecipients}
                    canChange={!isMerged}
                  />
                )}
                <LinksPanel
                  number={ticket.number}
                  links={links}
                  canAdd={!isMerged}
                />
              </div>
            </div>
          </div>
        </div>
      </PresenceProvider>
    </SplitProvider>
  );
}
