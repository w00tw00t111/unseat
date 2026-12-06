// The ticket timeline: messages as cards, everything else (status changes,
// assignments, AI steps, workflows that ran) as one quiet line each. Anything the
// AI wrote or did carries the "AI" badge so it's never mistaken for a person.

import {
  AlarmClock,
  Bot,
  CircleDot,
  GitMerge,
  Lock,
  Mail,
  ShieldAlert,
  Tag,
  Timer,
  UserRound,
} from "lucide-react";
import Link from "next/link";
import { MessageAttachments } from "@/components/editor/message-attachments";
import { WorkflowRunItem } from "@/components/workflows/workflow-run-item";
import type { TimelineItem } from "@/lib/services/tickets";
import { formatFieldValue, type FieldDefForSchema } from "@/lib/fields/schema";
import {
  linkLabel,
  type LinkDirection,
  type LinkType,
} from "@/lib/services/ticket-links-labels";
import { cn } from "@/lib/utils";
import { AiBadge, PRIORITY_LABEL, STATUS_LABEL } from "./chips";
import { EmailBody } from "./email-body";
import { MessageSplitMenu } from "./split/message-split-menu";
import { fullDate } from "./format";
import { TARGET_LABEL, shortDuration } from "./sla-format";
import { describeActionDecided, describeActionProposed, describeRelatedStep } from "./suggestions/describe";

type MessageItem = Extract<TimelineItem, { kind: "message" }>;
type EventItem = Extract<TimelineItem, { kind: "event" }>;

export type TimelineContext = {
  fields: FieldDefForSchema[];
  people: Record<string, string>;
  /** Email-created tickets were opened by the requester, so they get the credit. */
  requesterName: string;
  timeZone: string;
  /** Admins get a link from each workflow entry to its rule. */
  isAdmin: boolean;
  /** Messages a merge moved here: message id -> the ticket it came from ("from #102"). */
  mergedFrom?: Record<string, number>;
};

const label = (value: unknown) =>
  value === null || value === undefined || value === ""
    ? "none"
    : String(value);

/** One readable sentence per event, e.g. "changed status from New to Open". */
function describe(event: EventItem, ctx: TimelineContext): string | null {
  const person = (id: unknown) =>
    typeof id === "string" ? (ctx.people[id] ?? "someone") : "nobody";
  switch (event.type) {
    case "created":
      // Split and clone (v1.3): say where the ticket came from.
      if (event.meta.via === "split")
        return `opened this ticket, split from #${String(event.meta.fromTicketNumber)}`;
      if (event.meta.via === "clone")
        return `opened this ticket, cloned from #${String(event.meta.fromTicketNumber)}`;
      return event.meta.previousTicketNumber
        ? `opened this ticket (follows up on #${String(event.meta.previousTicketNumber)})`
        : event.meta.via === "email"
          ? "emailed support"
          : "opened this ticket";
    case "status_changed":
      return `changed status from ${STATUS_LABEL[event.oldValue as keyof typeof STATUS_LABEL] ?? label(event.oldValue)} to ${STATUS_LABEL[event.newValue as keyof typeof STATUS_LABEL] ?? label(event.newValue)}`;
    case "assigned":
      if (
        event.newValue &&
        event.actorName &&
        person(event.newValue) === event.actorName
      )
        return "took this ticket";
      return event.newValue
        ? `assigned this to ${person(event.newValue)}`
        : `unassigned ${person(event.oldValue)}`;
    case "field_changed": {
      if (event.field === "priority") {
        return `changed priority to ${PRIORITY_LABEL[event.newValue as keyof typeof PRIORITY_LABEL] ?? label(event.newValue)}`;
      }
      if (event.field === "summary")
        return event.newValue ? "updated the summary" : "cleared the summary";
      // A merge chain was flattened: this merged ticket now points straight at the newest primary.
      if (event.field === "merged_into")
        return `now points at #${label(event.newValue)} (its primary was merged there)`;
      // Teams are called departments on screen. Names are stored with the event, so a renamed or archived one still reads right.
      if (event.field === "team") {
        const to =
          typeof event.meta?.newName === "string" ? event.meta.newName : null;
        if (typeof event.meta?.oldName === "string" && to)
          return `changed department from ${event.meta.oldName} to ${to}`;
        return to ? `moved to ${to} department` : "changed department";
      }
      return `set ${event.field} to ${label(event.newValue)}`;
    }
    case "custom_field_changed": {
      const def = ctx.fields.find((f) => f.key === event.field);
      const name = def?.label ?? event.field;
      if (event.newValue === null || event.newValue === undefined) {
        // A dependent dropdown cleared because its parent changed (Model when Make changes).
        const parentKey =
          event.meta?.cleared === "parent_changed"
            ? event.meta.parent
            : undefined;
        const parent =
          typeof parentKey === "string"
            ? (ctx.fields.find((f) => f.key === parentKey)?.label ?? parentKey)
            : null;
        return parent
          ? `cleared ${name} because ${parent} changed`
          : `cleared ${name}`;
      }
      return `set ${name} to ${def ? formatFieldValue(def, event.newValue) : label(event.newValue)}`;
    }
    case "tag_added":
      return `added tag ${label(event.newValue)}`;
    case "tag_removed":
      return `removed tag ${label(event.oldValue)}`;
    // "changed status to Resolved" already says it; one line is enough.
    case "resolved":
      return null;
    case "reopened":
      return event.meta.via === "email"
        ? "reopened this ticket (the requester replied)"
        : "reopened this ticket";
    case "ai_step": {
      // Changes to the ticket's AI state say what happened and, if given, why.
      if (event.field === "ai_state") {
        const why = event.meta.reason ? `: ${label(event.meta.reason)}` : "";
        if (event.newValue === "skipped") return `skipped this ticket${why}`;
        if (event.newValue === "failed")
          return `couldn't process this ticket${why}`;
        if (event.newValue === "done") return "finished processing";
        return "started processing";
      }
      if (event.meta.step === "related") return describeRelatedStep(event.meta);
      return `ran ${label(event.meta.step)}${event.meta.status === "error" ? " (failed)" : ""}`;
    }
    case "action_proposed":
      return describeActionProposed(event.meta);
    // AI suggestions (v1.3): who approved, dismissed or linked instead.
    case "action_decided":
      return describeActionDecided(event.meta);
    case "collaborator_added": {
      const name =
        typeof event.meta?.name === "string"
          ? event.meta.name
          : person(event.newValue);
      return event.actorName === name
        ? "joined this ticket"
        : `added ${name} to this ticket`;
    }
    case "collaborator_removed": {
      const name =
        typeof event.meta?.name === "string"
          ? event.meta.name
          : person(event.oldValue);
      return event.actorName === name
        ? "left this ticket"
        : `took ${name} off this ticket`;
    }
    // Links read from this ticket's end: "linked Duplicate of #12".
    case "link_added":
    case "link_removed": {
      const m = event.meta as {
        type?: LinkType;
        direction?: LinkDirection;
        otherNumber?: number;
      };
      const what =
        m.type && m.direction
          ? `${linkLabel(m.type, m.direction)} #${m.otherNumber}`
          : `#${m.otherNumber}`;
      return event.type === "link_added"
        ? `linked ${what}`
        : `removed the link ${what}`;
    }
    case "recipient_added": {
      const who =
        typeof event.meta?.name === "string"
          ? `${event.meta.name} (${label(event.newValue)})`
          : label(event.newValue);
      return event.meta?.reason === "merge"
        ? `added ${who} to replies (from a merged ticket)`
        : `added ${who} to replies`;
    }
    // Merge (v1.3). Each reads from this ticket's end.
    case "merged": {
      const m = event.meta as {
        secondaryNumber?: number;
        secondarySubject?: string;
        movedMessages?: number;
        movedAttachments?: number;
      };
      const counts = [
        `${m.movedMessages ?? 0} ${m.movedMessages === 1 ? "message" : "messages"}`,
        ...(m.movedAttachments
          ? [
              `${m.movedAttachments} ${m.movedAttachments === 1 ? "file" : "files"}`,
            ]
          : []),
      ];
      return `merged #${m.secondaryNumber}${m.secondarySubject ? ` "${m.secondarySubject}"` : ""} into this ticket (${counts.join(", ")})`;
    }
    case "merged_into":
      return `merged this ticket into #${String(event.meta.primaryNumber)}`;
    case "unmerged":
      return typeof event.meta.secondaryNumber === "number"
        ? `unmerged #${event.meta.secondaryNumber}: its messages went back to it`
        : `unmerged this ticket from #${String(event.meta.primaryNumber)}`;
    case "split": {
      const moved = Array.isArray(event.meta.movedMessageIds)
        ? event.meta.movedMessageIds.length
        : 0;
      const to = `#${String(event.meta.newTicketNumber)}`;
      if (event.meta.mode === "excerpt")
        return `copied an excerpt to a new ticket, ${to}`;
      return `moved ${moved === 1 ? "1 message" : `${moved} messages`} to a new ticket, ${to}`;
    }
    case "cloned":
      return `cloned this ticket to #${String(event.meta.newTicketNumber)}`;
    case "recipient_removed":
      return `stopped sending replies to ${label(event.oldValue)}`;
    case "sla_applied":
    case "sla_warning":
    case "sla_breached":
    case "sla_met":
    case "sla_paused":
    case "sla_resumed":
      return describeSla(event, ctx);
    // Messages are shown as cards; their events would only repeat them.
    case "message_added":
      return null;
    default:
      return event.type.replaceAll("_", " ");
  }
}

const SLA_REASON: Record<string, string> = {
  created: "",
  priority: " after the priority changed",
  policy: "",
  calendar: " after its calendar changed",
  targets: " after the policy changed",
  reopened: " and restarted the resolution clock",
};

/**
 * SLA lines answer "which policy, why, and by when" (the glass box), e.g.
 * "applied policy Default (Urgent): first response by Dec 7, 9:00 AM".
 */
function describeSla(event: EventItem, ctx: TimelineContext): string {
  const m = event.meta as Record<string, unknown>;
  const when = (iso: unknown) =>
    typeof iso === "string"
      ? new Date(iso).toLocaleString("en", {
          weekday: "short",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          timeZone: ctx.timeZone,
        })
      : "no target";
  const target =
    TARGET_LABEL[m.target as keyof typeof TARGET_LABEL]?.toLowerCase() ??
    "target";
  switch (event.type) {
    case "sla_applied": {
      const priority =
        PRIORITY_LABEL[m.priority as keyof typeof PRIORITY_LABEL] ??
        label(m.priority);
      const matched =
        Array.isArray(m.matchedOn) && m.matchedOn.length
          ? ` (matched on ${m.matchedOn.join(", ")})`
          : "";
      const reason = SLA_REASON[String(m.reason)] ?? "";
      return `applied ${label(m.policyName)} (${priority})${matched}${reason}: respond by ${when(m.firstResponseDueAt)}, resolve by ${when(m.resolutionDueAt)}`;
    }
    case "sla_warning":
      return `warned: ${target} is past 75% of its target, due ${when(m.dueAt)}`;
    case "sla_breached": {
      const escalation = (m.escalation ?? {}) as {
        priority?: string;
        assigneeId?: string;
      };
      const steps = [
        escalation.priority
          ? `raising priority to ${PRIORITY_LABEL[escalation.priority as keyof typeof PRIORITY_LABEL] ?? escalation.priority}`
          : null,
        escalation.assigneeId
          ? `reassigning to ${ctx.people[escalation.assigneeId] ?? "another agent"}`
          : null,
      ].filter(Boolean);
      return `recorded a breach: ${target} was due ${when(m.dueAt)}${steps.length ? `, ${steps.join(" and ")}` : ""}`;
    }
    case "sla_met":
      return m.met
        ? `${target} target met on time`
        : `${target} target met late (was due ${when(m.dueAt)})`;
    case "sla_paused":
      return m.reason === "merged"
        ? "paused the clock while this ticket is merged"
        : "paused the clock while waiting on the requester";
    case "sla_resumed": {
      const seconds = typeof m.pausedSeconds === "number" ? m.pausedSeconds : 0;
      return `resumed the clock after ${shortDuration(seconds * 1000)} paused; resolution now due ${when(m.resolutionDueAt)}`;
    }
    default:
      return event.type;
  }
}

function actorName(event: EventItem, ctx: TimelineContext): string {
  // SLA lines are about the clock, not whoever's change moved it.
  if (event.type.startsWith("sla_")) return "SLA";
  if (event.actorName) return event.actorName;
  if (event.actorType === "ai") return "AI";
  if (event.actorType === "workflow") return "A workflow";
  if (event.actorType === "system")
    return event.type === "created" && event.meta.via === "email"
      ? ctx.requesterName
      : "Unseat";
  return "Someone";
}

function EventIcon({ type }: { type: string }) {
  const className = "size-3.5";
  if (type.startsWith("tag")) return <Tag aria-hidden className={className} />;
  if (type === "assigned")
    return <UserRound aria-hidden className={className} />;
  if (type === "merged" || type === "merged_into" || type === "unmerged")
    return <GitMerge aria-hidden className={className} />;
  if (type === "sla_breached")
    return (
      <AlarmClock aria-hidden className={cn(className, "text-destructive")} />
    );
  if (type === "sla_warning")
    return <Timer aria-hidden className={cn(className, "text-warning")} />;
  if (type.startsWith("sla_"))
    return <Timer aria-hidden className={className} />;
  return <CircleDot aria-hidden className={className} />;
}

function EventRow({ event, ctx }: { event: EventItem; ctx: TimelineContext }) {
  const text = describe(event, ctx);
  if (!text) return null;
  return (
    <li className="flex items-start gap-2.5 py-1.5 pl-1 text-[0.8rem] text-muted-foreground">
      <span className="mt-0.5 grid size-5 shrink-0 place-items-center text-muted-foreground">
        <EventIcon type={event.type} />
      </span>
      <p className="min-w-0 flex-1 leading-snug">
        {event.actorType === "ai" && <AiBadge className="mr-1.5 align-[1px]" />}
        <span className="font-medium text-foreground">
          {actorName(event, ctx)}
        </span>{" "}
        {text}
        <MergeEventLink event={event} />
        <time
          dateTime={event.createdAt}
          className="ml-2 whitespace-nowrap text-[0.72rem]"
        >
          {fullDate(event.createdAt, ctx.timeZone)}
        </time>
      </p>
    </li>
  );
}

/** Merge entries link to the other ticket, where its history continues. */
function MergeEventLink({ event }: { event: EventItem }) {
  const other =
    event.type === "merged" ||
    (event.type === "unmerged" &&
      typeof event.meta.secondaryNumber === "number")
      ? event.meta.secondaryNumber
      : event.type === "merged_into" || event.type === "unmerged"
        ? event.meta.primaryNumber
        : null;
  if (typeof other !== "number") return null;
  return (
    <Link
      href={`/tickets/${other}`}
      className="ml-1.5 text-link underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
    >
      Open #{other}
    </Link>
  );
}

function AiRunRow({ run }: { run: Extract<TimelineItem, { kind: "ai_run" }> }) {
  return (
    <li className="py-1.5 pl-1 text-[0.8rem] text-muted-foreground">
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer list-none items-start gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0 [&::-webkit-details-marker]:hidden">
          <span className="mt-0.5 grid size-5 shrink-0 place-items-center">
            <Bot aria-hidden className="size-3.5" />
          </span>
          <span className="min-w-0 flex-1 leading-snug">
            <AiBadge className="mr-1.5 align-[1px]" />
            <span className="font-medium text-foreground">{run.step}</span>
            <span
              className={cn(
                "ml-1.5",
                run.status === "error" && "text-destructive",
              )}
            >
              {run.status === "ok" ? "done" : run.status}
            </span>
            <span className="ml-2 text-[0.72rem] tabular-nums">
              {run.model} · {(run.latencyMs / 1000).toFixed(1)}s ·{" "}
              {run.inputTokens + run.outputTokens} tokens
            </span>
            <span className="ml-2 text-[0.72rem] text-link group-open:hidden">
              Show details
            </span>
          </span>
        </summary>
        <div className="mt-1.5 ml-7 rounded-lg border bg-background p-3">
          {run.error && <p className="mb-2 text-destructive">{run.error}</p>}
          <pre className="max-h-72 overflow-auto font-mono text-[0.72rem] leading-relaxed whitespace-pre-wrap text-foreground">
            {JSON.stringify(run.output, null, 2)}
          </pre>
        </div>
      </details>
    </li>
  );
}

function MessageCard({
  message,
  flags,
  timeZone,
}: {
  message: MessageItem;
  flags: Record<string, unknown>;
  timeZone: string;
}) {
  const internal = message.visibility === "internal";
  const ai = message.authorType === "ai";
  const unverified = flags.unverifiedAgentEmail === true;
  const who =
    message.authorType === "system"
      ? "Unseat"
      : ai
        ? "AI"
        : (message.author?.name ?? message.fromAddress ?? "Unknown sender");

  return (
    <li className="py-2">
      <article
        aria-label={`${internal ? "Internal note" : "Message"} from ${who}`}
        className={cn(
          "group/message rounded-xl border p-4",
          internal
            ? "border-warning/30 bg-warning-soft/60"
            : message.direction === "in"
              ? "bg-card"
              : "bg-background",
          unverified && "border-destructive/40",
        )}
      >
        <header className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.8rem]">
          {ai && <AiBadge />}
          {/* The badge already says "AI"; don't repeat it as a name. */}
          {!ai && <span className="font-medium">{who}</span>}
          {ai && !internal && (
            <span className="font-medium">Sent to the requester</span>
          )}
          {message.fromAddress && message.authorType !== "system" && !ai && (
            <span className="truncate text-muted-foreground">
              {message.fromAddress}
            </span>
          )}
          {internal && (
            <span className="inline-flex items-center gap-1 text-warning">
              <Lock aria-hidden className="size-3" />
              {ai ? "Draft · only agents see this" : "Internal note"}
            </span>
          )}
          {flags.via === "email" &&
            message.authorType === "agent" &&
            !unverified && (
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Mail aria-hidden className="size-3" />
                Replied by email
              </span>
            )}
          {flags.autoAck === true && (
            <span className="text-muted-foreground">
              Automatic acknowledgement
            </span>
          )}
          {typeof flags.movedFrom === "number" && (
            <span className="text-muted-foreground">
              from #{flags.movedFrom}
            </span>
          )}
          {typeof flags.excerptFrom === "number" && (
            <span className="text-muted-foreground">
              excerpt from #{flags.excerptFrom}
            </span>
          )}
          {unverified && (
            <span
              className="inline-flex items-center gap-1 text-destructive"
              title={String(flags.reason ?? "")}
            >
              <ShieldAlert aria-hidden className="size-3" />
              Unverified agent email, not sent
            </span>
          )}
          <time
            dateTime={message.createdAt}
            className="ml-auto text-[0.72rem] text-muted-foreground"
          >
            {fullDate(message.createdAt, timeZone)}
          </time>
          {/* Split this message out (hover menu, or a checkbox while picking several). */}
          <MessageSplitMenu messageId={message.id} who={who} />
        </header>

        {/* Text selected in here can be split into a new ticket (SelectionSplitButton). */}
        <div data-split-message={message.id}>
          <EmailBody text={message.bodyText} html={message.bodyHtml} />
        </div>

        {/* Every file, inline pictures too: the plain-text view doesn't show them. */}
        <MessageAttachments attachments={message.attachments} />
      </article>
    </li>
  );
}

export function Timeline({
  items,
  ctx,
}: {
  items: TimelineItem[];
  ctx: TimelineContext;
}) {
  // Flags written on each message's message_added event (via email, unverified, ...).
  const flags = new Map<string, Record<string, unknown>>();
  for (const item of items) {
    if (
      item.kind === "event" &&
      item.type === "message_added" &&
      typeof item.meta.messageId === "string"
    ) {
      flags.set(item.meta.messageId, item.meta);
    }
  }
  // Each AI run is shown in detail, so its matching ai_step event (which
  // carries the run's id) would only repeat it. State changes stay visible.
  const runIds = new Set(
    items.flatMap((i) => (i.kind === "ai_run" ? [i.id] : [])),
  );

  return (
    <ol className="flex flex-col" aria-label="Timeline">
      {items.map((item) => {
        switch (item.kind) {
          case "message":
            return (
              <MessageCard
                key={item.id}
                message={item}
                // A message a merge moved has its events on the old ticket: label where it came from.
                flags={
                  ctx.mergedFrom?.[item.id] !== undefined
                    ? {
                        movedFrom: ctx.mergedFrom[item.id],
                        ...flags.get(item.id),
                      }
                    : (flags.get(item.id) ?? {})
                }
                timeZone={ctx.timeZone}
              />
            );
          case "event":
            if (
              item.type === "ai_step" &&
              typeof item.meta.runId === "string" &&
              runIds.has(item.meta.runId)
            )
              return null;
            if (item.type === "workflow_ran")
              return (
                <WorkflowRunItem
                  key={item.id}
                  event={item}
                  isAdmin={ctx.isAdmin}
                  timeZone={ctx.timeZone}
                />
              );
            return <EventRow key={item.id} event={item} ctx={ctx} />;
          case "ai_run":
            return <AiRunRow key={item.id} run={item} />;
        }
      })}
    </ol>
  );
}
