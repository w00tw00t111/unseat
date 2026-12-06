// Ticket service: the only code that reads or changes tickets.
//
// Every function is shaped fn(actor, input): the input is checked by an
// exported zod schema, permissions by assertCan, and the result is a plain
// object. The UI, the email intake, the AI pipeline, workflows and (in v1.5)
// the REST API and MCP server all call these same functions.
//
// Rule 6: every change writes ticket_events in the same transaction, so a
// change and its history are saved together or not at all.

import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, ilike, inArray, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { assertAiReplyAllowed } from "@/lib/ai/guard";
import type { Actor } from "@/lib/auth/actor";
import { assertCan } from "@/lib/auth/can";
import { assertTicketVisible, ticketAccessWhere } from "@/lib/auth/ticket-access";
import { getDb, type Db } from "@/lib/db/client";
import {
  aiRuns,
  attachments,
  fieldDefinitions,
  jobs,
  messages,
  slaPolicies,
  teamMembers,
  teams,
  ticketEvents,
  tickets,
  users,
} from "@/lib/db/schema";
import { AI_STATES, CHANNELS, RESOLVED_BY, TICKET_PRIORITIES, TICKET_STATUSES } from "@/lib/db/schema/enums";
import { normalizeAddress } from "@/lib/email/headers";
import { replyMessageId } from "@/lib/email/message-id";
import { writeTicketEvent } from "@/lib/events/write-ticket-event";
import { chainIssues, clearInvalidChildren } from "@/lib/fields/chain";
import { buildCustomFieldSchema, missingRequiredToResolve, type FieldDefForSchema } from "@/lib/fields/schema";
import { Conflict, Forbidden, NotFound, ValidationFailed } from "@/lib/errors";
import { runTicketJobs } from "./intake";
import { getSupportSender, queueEmailSend, type DbOrTx, type Tx } from "./messages";
import { queueAgentNotification } from "./notifications";
import { syncSla } from "./sla-engine";
import { lockTicketForUpdate } from "./ticket-lock";
import { startingTeamId, userCanSeeTicket } from "./ticket-teams";
import { addCollaboratorsInTx } from "./collaborators";
import { findMentions } from "@/lib/tickets/mentions";
import { isBlockedFile, isDisplayableImage, MAX_FILES_PER_MESSAGE, outgoingFileIssues } from "@/lib/attachments/rules";
import { attachmentUrl, htmlToText, sanitizeAgentHtml } from "@/lib/email/sanitize";
import { WORKFLOW_RUN_JOB } from "@/lib/workflows/engine";
import { slaState, type SlaStateDto } from "@/lib/sla/state";
import { PageInput, parseInput, type Page } from "./shared";
import { ConditionsSchema } from "@/lib/workflows/conditions";
import { decodeCursor, encodeCursor, escapeLike, TICKET_SORT_FIELDS, type TicketSort } from "./tickets-query";
import { ticketFilterForView } from "./views";
import { assertStatusChangeAllowed, isTaskTicket, onTaskStatusChanged } from "./runbooks";

type Status = (typeof TICKET_STATUSES)[number];
type Priority = (typeof TICKET_PRIORITIES)[number];

// ---------------------------------------------------------------------------
// Shapes returned to callers
// ---------------------------------------------------------------------------

/** What a ticket looks like outside the service (plain, serializable). */
export type TicketDto = {
  number: number;
  subject: string;
  status: Status;
  priority: Priority;
  category: string | null;
  tags: string[];
  requester: { id: string; name: string; email: string };
  assignee: { id: string; name: string } | null;
  /** The ticket's team (shown as its department). */
  team: { id: string; name: string } | null;
  summary: string | null;
  custom: Record<string, unknown>;
  channel: (typeof CHANNELS)[number];
  aiState: (typeof AI_STATES)[number];
  resolvedBy: (typeof RESOLVED_BY)[number] | null;
  firstResponseAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** SLA clocks computed at read time (never written on read). */
  sla: SlaStateDto;
  /** Merged into another ticket (v1.3): closed, with its conversation on that ticket. */
  merged: boolean;
};

/** A ticket plus the AI draft waiting for the agent, if any. */
export type TicketDetailDto = TicketDto & {
  draft: { messageId: string; bodyText: string; createdAt: string } | null;
  /** Name of the SLA policy that applies, for the header chip's tooltip. */
  slaPolicyName: string | null;
};

export type MessageDto = {
  id: string;
  direction: "in" | "out";
  visibility: "public" | "internal";
  authorType: "requester" | "agent" | "ai" | "system";
  author: { id: string; name: string } | null;
  fromAddress: string | null;
  to: { address: string; name?: string }[];
  cc: { address: string; name?: string }[];
  bodyText: string;
  bodyHtml: string | null;
  /**
   * Files on the message. `url` serves the file. `inline` files are pictures
   * the HTML shows (not listed again as chips). `blocked` files could run
   * code: shown with a warning, offered only as a download.
   */
  attachments: { id: string; filename: string; contentType: string; size: number; url: string; inline: boolean; blocked: boolean }[];
  createdAt: string;
};

export type TimelineItem =
  | ({ kind: "message" } & MessageDto)
  | {
      kind: "event";
      id: string;
      type: string;
      actorType: string;
      actorName: string | null;
      field: string | null;
      oldValue: unknown;
      newValue: unknown;
      meta: Record<string, unknown>;
      createdAt: string;
    }
  | {
      kind: "ai_run";
      id: string;
      step: string;
      provider: string;
      model: string;
      status: string;
      output: unknown;
      error: string | null;
      inputTokens: number;
      outputTokens: number;
      latencyMs: number;
      createdAt: string;
    };

// ---------------------------------------------------------------------------
// Input schemas (they double as the v1.5 REST/MCP contracts)
// ---------------------------------------------------------------------------

/** Saved filters on the inbox. */
export const TICKET_VIEWS = ["mine", "unassigned", "open", "ai_resolved", "all"] as const;

export const SLA_FILTERS = ["soon", "breached"] as const;

export const ListTicketsInput = PageInput.extend({
  view: z.enum(TICKET_VIEWS).optional(),
  status: z.array(z.enum(TICKET_STATUSES)).optional(),
  priority: z.array(z.enum(TICKET_PRIORITIES)).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  requesterId: z.string().uuid().optional(),
  tag: z.string().optional(),
  search: z.string().max(200).optional(),
  // Rule 7: any custom field is filterable, by key. A list means "any of".
  custom: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])).optional(),
  // "soon": a ticking target is past its 75% warning point. "breached": a
  // target is overdue and not met.
  sla: z.enum(SLA_FILTERS).optional(),
  /**
   * Leave out for the view's own sort, or newest first. `id` breaks ties, so
   * pages never skip or repeat a row.
   */
  sort: z
    .object({ by: z.enum(TICKET_SORT_FIELDS).default("created_at"), dir: z.enum(["asc", "desc"]).default("desc") })
    .optional(),
  /** A saved view to list. Its conditions AND with the filters above, so the filter bar can narrow it. */
  viewId: z.string().uuid().optional(),
  /** Filter-bar conditions in the workflow format (Rule 7: any field). Not together with viewId. */
  conditions: ConditionsSchema.optional(),
});

/** A page of tickets, plus fields the view or conditions use that were archived (they count as empty). */
export type TicketListPage = Page<TicketDto> & { archivedFields: { field: string; label: string }[] };

export const GetTicketInput = z.object({ number: z.number().int().positive() });

export const CreateTicketInput = z.object({
  subject: z.string().trim().min(1).max(500),
  bodyText: z.string().default(""),
  requesterEmail: z.string().email(),
  requesterName: z.string().optional(),
  channel: z.enum(CHANNELS).default("email"),
  priority: z.enum(TICKET_PRIORITIES).optional(),
});

export const UpdateTicketInput = z.object({
  number: z.number().int().positive(),
  status: z.enum(TICKET_STATUSES).optional(),
  priority: z.enum(TICKET_PRIORITIES).optional(),
  category: z.string().trim().max(100).nullable().optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  /** Move the ticket to another team (department). Any active team; the assignee stays. */
  teamId: z.string().uuid().optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(30).optional(),
  summary: z.string().max(2000).nullable().optional(),
  // Validated against active field definitions by lib/fields.
  custom: z.record(z.string(), z.unknown()).optional(),
});

/**
 * What a reply or note says. Send `bodyHtml` from the rich editor (cleaned on
 * the server, and the text version is derived from it) or plain `bodyText`.
 * `attachmentIds` are files uploaded to this ticket by the same person and
 * not yet sent; images the HTML shows are attached inline automatically.
 * At least one of text or files is required.
 */
const MessageBody = {
  bodyText: z.string().trim().max(50_000).optional(),
  bodyHtml: z.string().max(500_000).optional(),
  attachmentIds: z.array(z.string().uuid()).max(MAX_FILES_PER_MESSAGE).optional(),
};

export const ReplyInput = z.object({
  number: z.number().int().positive(),
  ...MessageBody,
  /** AI replies only: published KB articles the answer is grounded in. */
  citedArticleIds: z.array(z.string().uuid()).optional(),
  /** AI replies only: how sure the model is, 0 to 1. */
  confidence: z.number().min(0).max(1).optional(),
});

export const AddNoteInput = z.object({
  number: z.number().int().positive(),
  ...MessageBody,
});

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const assignees = alias(users, "assignees");
// Aliased so a view's team roll-up subqueries (on "teams") never bind to this join.
const ticketTeams = alias(teams, "ticket_teams");

const ticketColumns = {
  id: tickets.id,
  number: tickets.number,
  subject: tickets.subject,
  status: tickets.status,
  priority: tickets.priority,
  category: tickets.category,
  tags: tickets.tags,
  summary: tickets.summary,
  custom: tickets.custom,
  channel: tickets.channel,
  aiState: tickets.aiState,
  resolvedBy: tickets.resolvedBy,
  firstResponseAt: tickets.firstResponseAt,
  resolvedAt: tickets.resolvedAt,
  createdAt: tickets.createdAt,
  updatedAt: tickets.updatedAt,
  slaPolicyId: tickets.slaPolicyId,
  firstResponseDueAt: tickets.firstResponseDueAt,
  firstResponseWarnAt: tickets.firstResponseWarnAt,
  firstResponseBreached: tickets.firstResponseBreached,
  resolutionDueAt: tickets.resolutionDueAt,
  resolutionWarnAt: tickets.resolutionWarnAt,
  resolutionBreached: tickets.resolutionBreached,
  slaPausedAt: tickets.slaPausedAt,
  requesterId: users.id,
  requesterName: users.name,
  requesterEmail: users.email,
  assigneeId: assignees.id,
  assigneeName: assignees.name,
  teamId: tickets.teamId,
  teamName: ticketTeams.name,
  runbookId: tickets.runbookId,
  mergedIntoId: tickets.mergedIntoId,
};

type TicketRow = {
  [K in keyof typeof ticketColumns]: (typeof ticketColumns)[K]["_"]["data"] | (K extends "assigneeId" | "assigneeName" | "teamName" ? null : never);
};

function ticketQuery(db: DbOrTx) {
  return db
    .select(ticketColumns)
    .from(tickets)
    .innerJoin(users, eq(users.id, tickets.requesterId))
    .leftJoin(assignees, eq(assignees.id, tickets.assigneeId))
    .leftJoin(ticketTeams, eq(ticketTeams.id, tickets.teamId));
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function toDto(row: TicketRow, now: Date = new Date()): TicketDto {
  return {
    number: row.number,
    subject: row.subject,
    status: row.status,
    priority: row.priority,
    category: row.category,
    tags: row.tags,
    requester: { id: row.requesterId, name: row.requesterName, email: row.requesterEmail },
    assignee: row.assigneeId && row.assigneeName ? { id: row.assigneeId, name: row.assigneeName } : null,
    team: row.teamId ? { id: row.teamId, name: row.teamName ?? "" } : null,
    summary: row.summary,
    custom: row.custom,
    channel: row.channel,
    aiState: row.aiState,
    resolvedBy: row.resolvedBy,
    firstResponseAt: iso(row.firstResponseAt),
    resolvedAt: iso(row.resolvedAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    // Runbook tickets and tasks have no SLA: never show a countdown, even
    // on a row that picked one up before syncSla started clearing them.
    sla: slaState(row.runbookId ? { ...row, ...NO_SLA } : row, now),
    merged: row.mergedIntoId !== null,
  };
}

/** The SLA columns of a ticket with no SLA (runbooks). */
const NO_SLA = {
  firstResponseDueAt: null,
  firstResponseWarnAt: null,
  firstResponseBreached: false,
  resolutionDueAt: null,
  resolutionWarnAt: null,
  resolutionBreached: false,
  slaPausedAt: null,
} as const;

/** Load a ticket by number, without any access check. Only for re-reading a ticket the caller already got through loadTicket. */
async function loadTicketRow(db: DbOrTx, number: number): Promise<TicketRow | undefined> {
  const [row] = await ticketQuery(db).where(eq(tickets.number, number));
  return row as TicketRow | undefined;
}

/**
 * Load a ticket by number and check the actor may see it: their role, then
 * the team rule (lib/auth/ticket-access.ts). A ticket outside someone's
 * teams is "not found", exactly like a number that doesn't exist, so its
 * existence never leaks.
 */
async function loadTicket(db: DbOrTx, actor: Actor, number: number): Promise<TicketRow> {
  const row = await loadTicketRow(db, number);
  const missing = `Ticket #${number} not found`;
  if (!row) throw new NotFound(missing);
  assertCan(actor, "ticket.read", { requesterId: row.requesterId });
  await assertTicketVisible(actor, row, db, missing);
  return row;
}

/**
 * A merged ticket is read-only: its conversation lives on the ticket it was
 * merged into, so changes, replies and notes go there. Unmerge undoes it.
 */
function assertNotMerged(row: TicketRow): void {
  if (row.mergedIntoId) throw new Conflict(`Ticket #${row.number} is merged into another ticket. Work on that one, or unmerge this first.`);
}

/** Active custom ticket fields, in display order. */
export async function activeTicketFields(db: DbOrTx = getDb()) {
  return db
    .select()
    .from(fieldDefinitions)
    .where(and(eq(fieldDefinitions.entity, "ticket"), isNull(fieldDefinitions.archivedAt)))
    .orderBy(asc(fieldDefinitions.position), asc(fieldDefinitions.createdAt));
}

function toSchemaDefs(defs: Awaited<ReturnType<typeof activeTicketFields>>): FieldDefForSchema[] {
  return defs.map((d) => ({
    key: d.key,
    label: d.label,
    type: d.type,
    options: d.options,
    dependsOn: d.dependsOn,
    requiredToResolve: d.requiredToResolve,
    archived: d.archivedAt !== null,
  }));
}

/** Requesters (and any future requester-scoped actor) only ever see their own tickets. */
function requesterScope(actor: Actor): string | null {
  return actor.type === "user" && actor.role === "requester" ? actor.id : null;
}

/** The message author type that matches an actor. */
function authorTypeFor(actor: Actor): "agent" | "ai" | "system" {
  if (actor.type === "ai") return "ai";
  if (actor.type === "system" || actor.type === "workflow") return "system";
  return "agent";
}

/** resolved_by: 'ai' when the AI resolves, 'agent' for people and API clients. */
function resolvedByFor(actor: Actor): "agent" | "ai" | null {
  if (actor.type === "ai") return "ai";
  if (actor.type === "user" || actor.type === "api_key" || actor.type === "mcp") return "agent";
  return null;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export type SlaFilter = (typeof SLA_FILTERS)[number];

/**
 * WHERE clause for the inbox's SLA filters, on the `tickets` table. Shared so
 * other counts (e.g. the reports wallboard) use exactly the same definition.
 *
 * - "soon": a ticking clock (not paused, not met, not already breached) is
 *   past its 75% warning point but not yet due.
 * - "breached": a clock that is still open (first response not sent, or
 *   ticket not resolved/closed) is marked breached or past its due date.
 *   Paused tickets count only if the breach was already recorded.
 *
 * Matches slaState on read. Uses the stored warning points and due dates
 * (indexed), so no calendar math per row. Pass the same `now` for every
 * count on one screen so they agree.
 */
export function slaFilter(kind: SlaFilter, now: Date): SQL {
  // Raw SQL skips the column's Date mapping, so pass an explicit timestamp.
  const at = sql`${now.toISOString()}::timestamptz`;
  const firstTicking = sql`${tickets.firstResponseAt} is null`;
  const resolutionTicking = sql`${tickets.status} not in ('resolved', 'closed')`;
  if (kind === "soon") {
    return sql`${tickets.slaPausedAt} is null and (
      (${firstTicking} and not ${tickets.firstResponseBreached} and ${tickets.firstResponseWarnAt} <= ${at} and ${tickets.firstResponseDueAt} > ${at})
      or (${resolutionTicking} and not ${tickets.resolutionBreached} and ${tickets.resolutionWarnAt} <= ${at} and ${tickets.resolutionDueAt} > ${at}))`;
  }
  return sql`(
    (${firstTicking} and (${tickets.firstResponseBreached} or (${tickets.slaPausedAt} is null and ${tickets.firstResponseDueAt} <= ${at})))
    or (${resolutionTicking} and (${tickets.resolutionBreached} or (${tickets.slaPausedAt} is null and ${tickets.resolutionDueAt} <= ${at}))))`;
}

export async function list(actor: Actor, input: z.input<typeof ListTicketsInput>): Promise<TicketListPage> {
  const filters = parseInput(ListTicketsInput, input);
  if (filters.viewId && filters.conditions) throw new ValidationFailed({ viewId: "Use a view or conditions, not both" });
  const scope = requesterScope(actor);
  assertCan(actor, "ticket.read", scope ? { requesterId: scope } : {});
  const db = getDb();

  // Only tickets this actor may see (their teams, assigned, or shared with them).
  const where: SQL[] = [ticketAccessWhere(actor)];
  if (scope) where.push(eq(tickets.requesterId, scope));

  switch (filters.view) {
    case "mine":
      // Mine = assigned to me and still being worked.
      if (actor.id) where.push(eq(tickets.assigneeId, actor.id));
      where.push(notInArray(tickets.status, ["resolved", "closed"]));
      break;
    case "unassigned":
      where.push(isNull(tickets.assigneeId), notInArray(tickets.status, ["resolved", "closed"]));
      break;
    case "open":
      where.push(inArray(tickets.status, ["new", "open", "pending"]));
      break;
    case "ai_resolved":
      where.push(eq(tickets.resolvedBy, "ai"));
      break;
  }

  if (filters.status?.length) where.push(inArray(tickets.status, filters.status));
  if (filters.priority?.length) where.push(inArray(tickets.priority, filters.priority));
  if (filters.assigneeId === null) where.push(isNull(tickets.assigneeId));
  else if (filters.assigneeId) where.push(eq(tickets.assigneeId, filters.assigneeId));
  if (filters.requesterId) where.push(eq(tickets.requesterId, filters.requesterId));
  if (filters.tag) where.push(sql`${tickets.tags} @> array[${filters.tag.toLowerCase()}]::text[]`);

  if (filters.search?.trim()) {
    const term = filters.search.trim();
    const pattern = `%${escapeLike(term)}%`;
    const number = term.match(/^#?(\d{1,9})$/)?.[1];
    where.push(
      or(
        ilike(tickets.subject, pattern),
        ilike(users.name, pattern),
        ilike(users.email, pattern),
        ...(number ? [eq(tickets.number, Number(number))] : []),
      )!,
    );
  }

  if (filters.custom && Object.keys(filters.custom).length > 0) {
    const defs = await activeTicketFields(db);
    for (const [key, raw] of Object.entries(filters.custom)) {
      const def = defs.find((d) => d.key === key);
      if (!def) throw new ValidationFailed({ [`custom.${key}`]: "Unknown field" });
      const values = Array.isArray(raw) ? raw : [raw];
      if (values.length === 0) continue;
      // Containment (@>) and key-exists (?) both use the GIN index on custom.
      const conditions = values.map((value) => {
        if (def.type === "multiselect") return sql`${tickets.custom} -> ${key} ? ${String(value)}`;
        if (def.type === "checkbox") {
          // "No" also matches tickets where the box was never touched.
          const checked = sql`${tickets.custom} @> ${JSON.stringify({ [key]: true })}::jsonb`;
          return value === true || value === "true" ? checked : sql`not (${checked})`;
        }
        // URLs and forms send numbers as text; stored values are JSON numbers.
        const typed = (def.type === "number" || def.type === "decimal") && typeof value === "string" ? Number(value) : value;
        return sql`${tickets.custom} @> ${JSON.stringify({ [key]: typed })}::jsonb`;
      });
      where.push(or(...conditions)!);
    }
  }

  const now = new Date();
  if (filters.sla) where.push(slaFilter(filters.sla, now));

  // Saved views and filter-bar conditions (lib/services/views.ts compiles them).
  let archivedFields: TicketListPage["archivedFields"] = [];
  let viewSort: Partial<TicketSort> = {};
  if (filters.viewId || filters.conditions) {
    const view = await ticketFilterForView(actor, filters.viewId ? { viewId: filters.viewId } : { conditions: filters.conditions! }, now);
    where.push(view.where);
    archivedFields = view.archivedFields;
    viewSort = view.sort;
  } else {
    // No view or conditions: runbook task tickets stay out, as in every view
    // that doesn't ask about them (taskTicketsDefault in ./tickets-query).
    where.push(sql`not (${tickets.runbookId} is not null and ${tickets.taskKey} is not null)`);
  }

  const by = filters.sort?.by ?? viewSort.by ?? "created_at";
  const dir = filters.sort?.dir ?? viewSort.dir ?? "desc";
  const sortColumn = by === "updated_at" ? tickets.updatedAt : tickets.createdAt;
  const cursor = filters.cursor ? decodeCursor(filters.cursor) : null;
  if (filters.cursor && (!cursor || cursor.by !== by)) throw new ValidationFailed({ cursor: "Invalid cursor" });
  if (cursor) {
    // The cursor is the last row's (sort value, id): continue just past it.
    const after = sql`(${sortColumn}, ${tickets.id})`;
    const mark = sql`(${cursor.at}::timestamptz, ${cursor.id}::uuid)`;
    where.push(dir === "desc" ? sql`${after} < ${mark}` : sql`${after} > ${mark}`);
  }
  const order = dir === "desc" ? desc : asc;

  const rows = await db
    .select({ ...ticketColumns, cursorAt: sql<string>`${sortColumn}::text` })
    .from(tickets)
    .innerJoin(users, eq(users.id, tickets.requesterId))
    .leftJoin(assignees, eq(assignees.id, tickets.assigneeId))
    .leftJoin(ticketTeams, eq(ticketTeams.id, tickets.teamId))
    .where(and(...where))
    .orderBy(order(sortColumn), order(tickets.id))
    .limit(filters.limit + 1);

  const page = rows.slice(0, filters.limit);
  const last = page[page.length - 1];
  return {
    items: page.map((row) => toDto(row as TicketRow, now)),
    nextCursor: rows.length > filters.limit && last ? encodeCursor({ at: last.cursorAt, id: last.id, by }) : null,
    archivedFields,
  };
}

export async function get(actor: Actor, input: z.input<typeof GetTicketInput>): Promise<TicketDetailDto> {
  const { number } = parseInput(GetTicketInput, input);
  const db = getDb();
  const row = await loadTicket(db, actor, number);
  const [draft, policy] = await Promise.all([
    findDraft(db, row.id),
    row.slaPolicyId
      ? db.select({ name: slaPolicies.name }).from(slaPolicies).where(eq(slaPolicies.id, row.slaPolicyId)).then((r) => r[0])
      : undefined,
  ]);
  return { ...toDto(row), draft, slaPolicyName: policy?.name ?? null };
}

/**
 * The AI draft for the reply box: the newest internal AI-written message,
 * as long as nothing has been sent since (otherwise it's stale).
 */
async function findDraft(db: DbOrTx, ticketId: string): Promise<TicketDetailDto["draft"]> {
  const [draft] = await db
    .select({ id: messages.id, bodyText: messages.bodyText, createdAt: messages.createdAt })
    .from(messages)
    .where(and(eq(messages.ticketId, ticketId), eq(messages.visibility, "internal"), eq(messages.authorType, "ai")))
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (!draft) return null;
  const [newerOut] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.ticketId, ticketId),
        eq(messages.direction, "out"),
        eq(messages.visibility, "public"),
        // Compared inside Postgres to keep full (microsecond) precision.
        sql`${messages.createdAt} > (select m.created_at from messages m where m.id = ${draft.id})`,
      ),
    )
    .limit(1);
  if (newerOut) return null;
  return { messageId: draft.id, bodyText: draft.bodyText, createdAt: draft.createdAt.toISOString() };
}

async function loadMessages(db: DbOrTx, ticketId: string): Promise<MessageDto[]> {
  const authors = alias(users, "authors");
  const rows = await db
    .select({ message: messages, authorName: authors.name })
    .from(messages)
    .leftJoin(authors, eq(authors.id, messages.authorId))
    .where(eq(messages.ticketId, ticketId))
    .orderBy(asc(messages.createdAt), asc(messages.id));
  const files = rows.length
    ? await db
        .select({
          id: attachments.id,
          messageId: attachments.messageId,
          filename: attachments.filename,
          contentType: attachments.contentType,
          size: attachments.size,
          inline: attachments.inline,
        })
        .from(attachments)
        .where(inArray(attachments.messageId, rows.map((r) => r.message.id)))
        .orderBy(asc(attachments.createdAt), asc(attachments.id))
    : [];
  return rows.map(({ message: m, authorName }) => ({
    id: m.id,
    direction: m.direction,
    visibility: m.visibility,
    authorType: m.authorType,
    author: m.authorId && authorName ? { id: m.authorId, name: authorName } : null,
    fromAddress: m.fromAddress,
    to: m.to,
    cc: m.cc,
    bodyText: m.bodyText,
    bodyHtml: m.bodyHtmlSanitized,
    attachments: files
      .filter((f) => f.messageId === m.id)
      .map((f) => ({
        id: f.id,
        filename: f.filename,
        contentType: f.contentType,
        size: f.size,
        url: attachmentUrl(f.id),
        inline: f.inline,
        blocked: isBlockedFile(f),
      })),
    createdAt: m.createdAt.toISOString(),
  }));
}

/** Messages on a ticket, oldest first. The AI pipeline reads these. */
export async function listMessages(
  actor: Actor,
  input: z.input<typeof GetTicketInput>,
): Promise<{ id: string; direction: "in" | "out"; visibility: "public" | "internal"; authorType: MessageDto["authorType"]; fromAddress: string | null; bodyText: string; createdAt: string }[]> {
  const { number } = parseInput(GetTicketInput, input);
  const db = getDb();
  const row = await loadTicket(db, actor, number);
  const all = await loadMessages(db, row.id);
  // Requesters never see internal notes.
  const visible = requesterScope(actor) ? all.filter((m) => m.visibility === "public") : all;
  return visible.map((m) => ({
    id: m.id,
    direction: m.direction,
    visibility: m.visibility,
    authorType: m.authorType,
    fromAddress: m.fromAddress,
    bodyText: m.bodyText,
    createdAt: m.createdAt,
  }));
}

/**
 * Everything that happened on a ticket, oldest first: messages, events, AI
 * steps. This is the read model for the ticket page. Workflows show up as
 * their `workflow_ran` events: only rules that matched, never the misses
 * the engine also logs in workflow_runs.
 */
export async function timeline(actor: Actor, input: z.input<typeof GetTicketInput>): Promise<TimelineItem[]> {
  const { number } = parseInput(GetTicketInput, input);
  const db = getDb();
  const row = await loadTicket(db, actor, number);
  if (requesterScope(actor)) throw new Forbidden("Requesters can't view the timeline");

  const actors = alias(users, "event_actors");
  const [msgs, events, runs] = await Promise.all([
    loadMessages(db, row.id),
    db
      .select({ event: ticketEvents, actorName: actors.name })
      .from(ticketEvents)
      .leftJoin(actors, sql`${ticketEvents.actorType} = 'user' and ${actors.id}::text = ${ticketEvents.actorId}`)
      .where(eq(ticketEvents.ticketId, row.id))
      // Full database precision; the stable sort below keeps this order on ties.
      .orderBy(asc(ticketEvents.createdAt)),
    db.select().from(aiRuns).where(eq(aiRuns.ticketId, row.id)),
  ]);

  const items: TimelineItem[] = [
    ...msgs.map((m) => ({ kind: "message" as const, ...m })),
    ...events.map(({ event: e, actorName }) => ({
      kind: "event" as const,
      id: e.id,
      type: e.type,
      actorType: e.actorType,
      actorName,
      field: e.field,
      oldValue: e.oldValue,
      newValue: e.newValue,
      meta: e.meta,
      createdAt: e.createdAt.toISOString(),
    })),
    ...runs.map((r) => ({
      kind: "ai_run" as const,
      id: r.id,
      step: r.step,
      provider: r.provider,
      model: r.model,
      status: r.status,
      output: r.output,
      error: r.error,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      latencyMs: r.latencyMs,
      createdAt: r.createdAt.toISOString(),
    })),
  ];
  // "created" always comes first: it's the start of the history, even though
  // it's written a moment after the first message in the same transaction.
  // Other ties (same millisecond) are broken by meaning: messages, then the
  // events they caused. The sort is stable, so events keep their query order.
  const isCreated = (item: TimelineItem) => item.kind === "event" && item.type === "created";
  const rank = (item: TimelineItem) => ({ message: 1, event: 2, ai_run: 3 })[item.kind];
  return items.sort(
    (a, b) => Number(isCreated(b)) - Number(isCreated(a)) || a.createdAt.localeCompare(b.createdAt) || rank(a) - rank(b),
  );
}

export type AssigneeOption = { id: string; name: string; email: string; inTeam: boolean };

/**
 * Agents and admins, for the assignee picker. With a team (the ticket's),
 * that team's members come first (inTeam), then everyone else: assigning
 * outside the team is allowed, and gives that person access as assignee.
 */
export async function listAssignees(actor: Actor, input: { teamId?: string | null } = {}): Promise<AssigneeOption[]> {
  assertCan(actor, "ticket.update");
  const teamId = input.teamId ?? null;
  const inTeam = teamId
    ? sql<boolean>`exists (select 1 from ${teamMembers} where ${teamMembers.teamId} = ${teamId}::uuid and ${teamMembers.userId} = ${users.id})`
    : sql<boolean>`false`;
  return getDb()
    .select({ id: users.id, name: users.name, email: users.email, inTeam })
    .from(users)
    .where(inArray(users.role, ["agent", "admin"]))
    .orderBy(...(teamId ? [desc(inTeam)] : []), asc(users.name));
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/** Find the requester's user row by email, creating one (no credentials) if new. */
async function findOrCreateRequester(tx: Tx, email: string, name?: string) {
  const address = normalizeAddress(email);
  await tx
    .insert(users)
    .values({ email: address, name: name?.trim() || address.split("@")[0], role: "requester" })
    .onConflictDoNothing({ target: users.email });
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.email, address));
  return user;
}

/** A ticket opened by an agent or API client on someone's behalf (no acknowledgement email). */
export async function create(actor: Actor, input: z.input<typeof CreateTicketInput>): Promise<TicketDto> {
  assertCan(actor, "ticket.create");
  const data = parseInput(CreateTicketInput, input);
  const db = getDb();
  const number = await db.transaction(async (tx) => {
    const requester = await findOrCreateRequester(tx, data.requesterEmail, data.requesterName);
    // Opened by an agent: their first team, so they keep seeing it; otherwise the default team.
    const teamId = await startingTeamId(tx, actor.type === "user" ? actor.id : null);
    const [ticket] = await tx
      .insert(tickets)
      .values({ subject: data.subject, requesterId: requester.id, channel: data.channel, priority: data.priority ?? "normal", teamId })
      .returning({ id: tickets.id, number: tickets.number });
    await writeTicketEvent(tx, actor, { ticketId: ticket.id, type: "created", meta: { via: actor.type } });
    // An agent in no team would lose sight of the ticket they just opened
    // (it starts in the default team): they're added to it instead.
    if (actor.type === "user" && actor.id && actor.role && !(await userCanSeeTicket(tx, { id: actor.id, role: actor.role }, { id: ticket.id, teamId, assigneeId: null }))) {
      await addCollaboratorsInTx(tx, actor, ticket, [actor.id]);
    }
    if (data.bodyText.trim()) {
      const [message] = await tx
        .insert(messages)
        .values({
          ticketId: ticket.id,
          channel: data.channel,
          direction: "in",
          visibility: "public",
          authorType: "requester",
          authorId: requester.id,
          bodyText: data.bodyText,
        })
        .returning({ id: messages.id });
      await writeTicketEvent(tx, actor, {
        ticketId: ticket.id,
        type: "message_added",
        meta: { via: actor.type, messageId: message.id, direction: "in", visibility: "public", authorType: "requester" },
      });
    }
    // Picks the SLA policy and sets the due dates (sla_applied).
    await syncSla(tx, actor, ticket.id);
    return ticket.number;
  });
  return toDto(await loadTicket(db, actor, number));
}

/**
 * Change status, priority, category, assignee, tags, summary or custom fields. One event per change.
 *
 * Pass `db` to run inside a caller's transaction (the workflow engine does,
 * so a rule's run, its changes and its events commit or roll back together).
 * Everything here stays inside it: emails and jobs are only queued, never
 * run, until the caller commits.
 *
 * `options.eventMeta` is added to every event this change writes, so a
 * merge's field changes say `via: "merge"` on the timeline and in reports.
 */
export async function update(
  actor: Actor,
  input: z.input<typeof UpdateTicketInput>,
  db: DbOrTx = getDb(),
  options: { eventMeta?: Record<string, unknown> } = {},
): Promise<TicketDto & { visible: boolean }> {
  const data = parseInput(UpdateTicketInput, input);

  await db.transaction(async (tx) => {
    // Lock the row so two agents changing the same ticket at once can't
    // both read the old values and write conflicting events.
    // (FOR NO KEY UPDATE: see lib/services/ticket-lock.ts.)
    const [locked] = await tx.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, data.number)).for("no key update");
    if (!locked) throw new NotFound(`Ticket #${data.number} not found`);
    const current = await loadTicket(tx, actor, data.number);
    assertNotMerged(current);
    assertCan(actor, "ticket.update", { requesterId: current.requesterId });

    const patch: Partial<typeof tickets.$inferInsert> = {};
    const events: Parameters<typeof writeTicketEvent>[2][] = [];
    const ticketId = current.id;

    // Custom fields first: validation errors should stop everything else.
    let nextCustom = current.custom;
    const defs = toSchemaDefs(await activeTicketFields(tx));
    if (data.custom && Object.keys(data.custom).length > 0) {
      if (actor.type === "ai") {
        // Defence in depth for Rule 8: the AI may only fill fields an admin
        // marked "AI may fill", even if the pipeline's own filter missed one.
        const allDefs = await activeTicketFields(tx);
        const blocked = Object.keys(data.custom).filter((key) => !allDefs.find((d) => d.key === key)?.aiFillable);
        if (blocked.length) throw new Forbidden(`AI may not set: ${blocked.join(", ")}`);
      }
      const parsed = buildCustomFieldSchema(defs).safeParse(data.custom);
      if (!parsed.success) {
        const issues: Record<string, string> = {};
        for (const issue of parsed.error.issues) {
          issues[`custom.${issue.path.join(".") || (issue as { keys?: string[] }).keys?.join(",") || "_"}`] = issue.message;
        }
        throw new ValidationFailed(issues);
      }
      const changes = parsed.data as Record<string, unknown>;
      const merged: Record<string, unknown> = { ...current.custom };
      for (const [key, value] of Object.entries(changes)) {
        if (value === undefined) continue;
        if (value === null) delete merged[key];
        else merged[key] = value;
      }
      // Dependent dropdowns: a new Make clears the Model and Color that no
      // longer fit, in this same update. A child this change sets on purpose
      // is never cleared silently: if it doesn't fit, the change is refused.
      const setOnPurpose = Object.keys(changes).filter((key) => changes[key] !== undefined && changes[key] !== null);
      const { values: chained, cleared } = clearInvalidChildren(defs, merged, { keep: setOnPurpose });
      const chainProblems = chainIssues(defs, chained);
      if (Object.keys(chainProblems).length) {
        throw new ValidationFailed(Object.fromEntries(Object.entries(chainProblems).map(([key, message]) => [`custom.${key}`, message])));
      }

      nextCustom = chained;
      for (const [key, value] of Object.entries(changes)) {
        if (value === undefined || sameValue(current.custom[key], value)) continue;
        events.push({ ticketId, type: "custom_field_changed", field: key, oldValue: current.custom[key] ?? null, newValue: value });
      }
      for (const gone of cleared) {
        if (current.custom[gone.key] === undefined) continue; // set and cleared in one go: nothing was stored
        events.push({
          ticketId,
          type: "custom_field_changed",
          field: gone.key,
          oldValue: gone.oldValue,
          newValue: null,
          meta: { cleared: "parent_changed", parent: gone.parentKey },
        });
      }
      if (events.length) patch.custom = nextCustom;
    }

    // Runbook tickets and their tasks: read once, used for the status rules below.
    const [runbookRole] = await tx.select({ runbookId: tickets.runbookId, taskKey: tickets.taskKey }).from(tickets).where(eq(tickets.id, ticketId));
    if (data.status !== undefined && data.status !== current.status) {
      const done = (s: string) => s === "resolved" || s === "closed";
      // A running runbook resolves itself; an approval task closes through its decision.
      if (runbookRole.runbookId) await assertStatusChangeAllowed(tx, { id: ticketId, ...runbookRole }, data.status);
      if (data.status === "resolved") {
        const missing = missingRequiredToResolve(defs, nextCustom);
        if (missing.length) {
          throw new ValidationFailed({ status: `Fill in before resolving: ${missing.join(", ")}` });
        }
      }
      patch.status = data.status;
      events.push({ ticketId, type: "status_changed", field: "status", oldValue: current.status, newValue: data.status });
      if (data.status === "resolved") {
        patch.resolvedAt = new Date();
        patch.resolvedBy = resolvedByFor(actor);
        events.push({ ticketId, type: "resolved", meta: { resolvedBy: patch.resolvedBy } });
      } else if (done(current.status) && !done(data.status)) {
        patch.resolvedAt = null;
        patch.resolvedBy = null;
        events.push({ ticketId, type: "reopened" });
      }
    }

    if (data.priority !== undefined && data.priority !== current.priority) {
      patch.priority = data.priority;
      events.push({ ticketId, type: "field_changed", field: "priority", oldValue: current.priority, newValue: data.priority });
    }

    if (data.category !== undefined && (data.category || null) !== current.category) {
      patch.category = data.category || null;
      events.push({ ticketId, type: "field_changed", field: "category", oldValue: current.category, newValue: patch.category });
    }

    if (data.summary !== undefined && (data.summary || null) !== current.summary) {
      patch.summary = data.summary || null;
      events.push({ ticketId, type: "field_changed", field: "summary", oldValue: current.summary, newValue: patch.summary });
    }

    let newAssignee: string | null = null;
    if (data.assigneeId !== undefined && data.assigneeId !== current.assigneeId) {
      if (data.assigneeId) {
        const [person] = await tx.select({ role: users.role }).from(users).where(eq(users.id, data.assigneeId));
        if (!person || (person.role !== "agent" && person.role !== "admin")) {
          throw new ValidationFailed({ assigneeId: "Assignee must be an agent or admin" });
        }
        newAssignee = data.assigneeId;
      }
      patch.assigneeId = data.assigneeId;
      events.push({ ticketId, type: "assigned", field: "assignee", oldValue: current.assigneeId, newValue: data.assigneeId });
    }

    // Anyone who can see a ticket may move it to any active team, even one
    // they're not in (the UI warns them first that they'll lose sight of it).
    if (data.teamId !== undefined && data.teamId !== current.teamId) {
      const [team] = await tx.select({ name: teams.name, archivedAt: teams.archivedAt }).from(teams).where(eq(teams.id, data.teamId));
      if (!team || team.archivedAt) throw new ValidationFailed({ teamId: "Pick an active department" });
      patch.teamId = data.teamId;
      events.push({
        ticketId,
        type: "field_changed",
        field: "team",
        oldValue: current.teamId,
        newValue: data.teamId,
        meta: { oldName: current.teamName, newName: team.name },
      });
    }

    if (data.tags !== undefined) {
      const next = [...new Set(data.tags.map((t) => t.toLowerCase()))];
      const added = next.filter((t) => !current.tags.includes(t));
      const removed = current.tags.filter((t) => !next.includes(t));
      if (added.length || removed.length) patch.tags = next;
      for (const tag of added) events.push({ ticketId, type: "tag_added", field: "tags", newValue: tag });
      for (const tag of removed) events.push({ ticketId, type: "tag_removed", field: "tags", oldValue: tag });
    }

    // Nothing changed: write nothing (no empty events, no updated_at bump).
    if (events.length === 0) return;

    await tx.update(tickets).set(patch).where(eq(tickets.id, ticketId));
    for (const event of events) {
      await writeTicketEvent(tx, actor, options.eventMeta ? { ...event, meta: { ...event.meta, ...options.eventMeta } } : event);
    }
    // Priority, status and any field a policy looks at can move the SLA:
    // pause on pending, re-match the policy, met on resolve, restart on reopen.
    await syncSla(tx, actor, ticketId);
    // A runbook task closing (or reopening): unblock what waited on it, and
    // resolve the runbook once every task is done. Same transaction.
    if (patch.status && isTaskTicket(runbookRole)) {
      await onTaskStatusChanged(tx, actor, { id: ticketId, ...runbookRole }, current.status, patch.status);
    }

    // People's edits (UI, API, MCP) run "ticket.updated" workflows. Changes
    // made by workflows, the AI or the system don't, so nothing cascades twice.
    if (actor.type === "user" || actor.type === "api_key" || actor.type === "mcp") {
      const eventKey = randomUUID();
      await tx.insert(jobs).values({
        type: WORKFLOW_RUN_JOB,
        payload: { ticketId, trigger: "ticket.updated", changes: workflowChanges(events, current.tags, patch.tags), eventKey },
        idempotencyKey: `workflows:${eventKey}`,
      });
    }

    // Tell the new assignee, unless they assigned the ticket to themselves.
    if (newAssignee && newAssignee !== actor.id) {
      await queueAgentNotification(tx, {
        userId: newAssignee,
        ticketId,
        ticketNumber: current.number,
        type: "assigned",
        idempotencyKey: `assigned:${ticketId}:${newAssignee}:${randomUUID()}`,
      });
    }
  });

  // Read back without the access check: the change was allowed, but a move to
  // another team can take the ticket out of the actor's sight. `visible` says
  // so, and the page leaves the ticket instead of showing "not found".
  const row = await loadTicketRow(db, data.number);
  if (!row) throw new NotFound(`Ticket #${data.number} not found`);
  const visible = await assertTicketVisible(actor, row, db).then(
    () => true,
    (err: unknown) => {
      if (err instanceof NotFound) return false;
      throw err;
    },
  );
  return { ...toDto(row), visible };
}

/** What an update changed, keyed by condition field name ("priority", "custom.plan"). */
function workflowChanges(
  events: Parameters<typeof writeTicketEvent>[2][],
  tagsBefore: string[],
  tagsAfter: string[] | undefined,
): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const e of events) {
    if (e.type === "status_changed") changes.status = { from: e.oldValue, to: e.newValue };
    else if (e.type === "field_changed" && e.field) changes[e.field] = { from: e.oldValue, to: e.newValue };
    else if (e.type === "assigned") changes.assignee = { from: e.oldValue ?? null, to: e.newValue ?? null };
    else if (e.type === "custom_field_changed" && e.field) changes[`custom.${e.field}`] = { from: e.oldValue ?? null, to: e.newValue ?? null };
  }
  if (tagsAfter) changes.tags = { from: tagsBefore, to: tagsAfter };
  return changes;
}

/**
 * The text and cleaned HTML of a reply or note. Rich HTML is sanitized
 * (Rule 9) and its text version derived from it; plain text is kept as is.
 */
function messageBody(data: { bodyText?: string; bodyHtml?: string; attachmentIds?: string[] }): {
  text: string;
  html: string | null;
  imageIds: string[];
} {
  let text = data.bodyText ?? "";
  let html: string | null = null;
  let imageIds: string[] = [];
  if (data.bodyHtml !== undefined) {
    const clean = sanitizeAgentHtml(data.bodyHtml);
    html = clean.html;
    imageIds = clean.imageIds;
    text = html ? htmlToText(html) : "";
    // Only formatting and no words: keep it as text only.
    if (!text && imageIds.length === 0) html = null;
  }
  if (!text.trim() && imageIds.length === 0 && !data.attachmentIds?.length) {
    throw new ValidationFailed({ bodyText: "Write a message or attach a file." });
  }
  if (text.length > 50_000) throw new ValidationFailed({ bodyText: "This message is too long (50,000 characters at most)." });
  return { text, html, imageIds };
}

/**
 * Attach uploaded files to a new message, inside its transaction. Each file
 * must be on this ticket, uploaded (finished) by this person, and not sent
 * yet; the set must fit the limits. Images the HTML shows become inline
 * (sent as cid: pictures); the rest are ordinary attachments. Returns what
 * was attached, for the timeline entry.
 */
async function claimFiles(
  tx: Tx,
  actor: Actor,
  input: { ticketId: string; messageId: string; attachmentIds?: string[]; imageIds: string[] },
): Promise<{ id: string; filename: string }[]> {
  const ids = [...new Set([...input.imageIds, ...(input.attachmentIds ?? []).map((id) => id.toLowerCase())])];
  if (ids.length === 0) return [];
  const refused = new ValidationFailed({
    attachmentIds: "Some files can't be attached: they're on another ticket, were uploaded by someone else, haven't finished uploading or were already sent.",
  });
  if (actor.type !== "user") throw refused;
  const rows = await tx.select().from(attachments).where(inArray(attachments.id, ids)).for("update");
  const usable = rows.filter(
    (r) => r.ticketId === input.ticketId && r.uploadedBy === actor.id && r.messageId === null && r.uploadedAt !== null,
  );
  if (usable.length !== ids.length) throw refused;
  const issues = outgoingFileIssues(usable);
  if (issues.length > 0) throw new ValidationFailed({ attachmentIds: issues.join(" ") });

  const inlineIds = usable.filter((r) => input.imageIds.includes(r.id) && isDisplayableImage(r)).map((r) => r.id);
  const otherIds = usable.filter((r) => !inlineIds.includes(r.id)).map((r) => r.id);
  // Content-ID is derived from the file id, so the same file always gets the same one.
  if (inlineIds.length) {
    await tx
      .update(attachments)
      .set({ messageId: input.messageId, inline: true, contentId: sql`${attachments.id}::text || '@unseat'` })
      .where(inArray(attachments.id, inlineIds));
  }
  if (otherIds.length) {
    await tx.update(attachments).set({ messageId: input.messageId, inline: false, contentId: null }).where(inArray(attachments.id, otherIds));
  }
  const byId = new Map(usable.map((r) => [r.id, r]));
  return ids.map((id) => ({ id, filename: byId.get(id)!.filename }));
}

/**
 * Public reply to the requester, sent by email from the support address.
 *
 * Pass `db` to run inside a caller's transaction (the workflow engine does,
 * so a rule's run, its changes and its events commit or roll back together).
 * Everything here stays inside it: emails and jobs are only queued, never
 * run, until the caller commits.
 */
export async function reply(actor: Actor, input: z.input<typeof ReplyInput>, db: DbOrTx = getDb()): Promise<{ messageId: string }> {
  const data = parseInput(ReplyInput, input);
  assertCan(actor, "ticket.reply");
  // Rule 8: the AI may only send when an admin enabled auto-send, it's
  // confident enough, and the answer cites published KB articles.
  if (actor.type === "ai") {
    await assertAiReplyAllowed({ citedArticleIds: data.citedArticleIds, confidence: data.confidence });
  }
  const body = messageBody(data);
  return db.transaction(async (tx) => {
    // Lock first: the reply inserts rows for this ticket, then updates it (lib/services/ticket-lock.ts).
    await lockTicketForUpdate(tx, { number: data.number });
    const current = await loadTicket(tx, actor, data.number);
    assertNotMerged(current);
    assertCan(actor, "ticket.reply", { requesterId: current.requesterId });
    // Runbook tasks never email anyone, whoever asks (a person, a workflow
    // or the AI): their conversation is internal notes only.
    const [role] = await tx.select({ runbookId: tickets.runbookId, taskKey: tickets.taskKey }).from(tickets).where(eq(tickets.id, current.id));
    if (role && isTaskTicket(role)) throw new ValidationFailed({ bodyText: "Runbook tasks take internal notes only: nothing on a task is emailed." });
    const support = await getSupportSender(tx);
    const [message] = await tx
      .insert(messages)
      .values({
        ticketId: current.id,
        channel: current.channel,
        direction: "out",
        visibility: "public",
        authorType: authorTypeFor(actor),
        authorId: actor.type === "user" ? actor.id : null,
        fromAddress: support.address,
        to: [{ address: current.requesterEmail, name: current.requesterName }],
        bodyText: body.text,
        bodyHtmlSanitized: body.html,
        emailMessageId: replyMessageId(current.number, support.domain),
      })
      .returning({ id: messages.id });
    const files = await claimFiles(tx, actor, { ticketId: current.id, messageId: message.id, attachmentIds: data.attachmentIds, imageIds: body.imageIds });
    await queueEmailSend(tx, { messageId: message.id, ticketId: current.id });
    // Only a person or the AI answering counts as the first response. An
    // automatic email from a workflow (like "we got your message") must not
    // stop the SLA clock, move the ticket to "open" or flatter the reports.
    const answers = actor.type !== "workflow" && actor.type !== "system";
    if (answers) {
      await tx
        .update(tickets)
        .set({ firstResponseAt: sql`coalesce(${tickets.firstResponseAt}, now())` })
        .where(eq(tickets.id, current.id));
    }
    await writeTicketEvent(tx, actor, {
      ticketId: current.id,
      type: "message_added",
      meta: {
        via: actor.type,
        messageId: message.id,
        direction: "out",
        visibility: "public",
        authorType: authorTypeFor(actor),
        ...(files.length ? { attachments: files } : {}),
        ...(data.citedArticleIds ? { citedArticleIds: data.citedArticleIds } : {}),
        ...(data.confidence !== undefined ? { confidence: data.confidence } : {}),
      },
    });
    // The first answer moves a new ticket into "open".
    if (answers && current.status === "new") {
      await tx.update(tickets).set({ status: "open" }).where(eq(tickets.id, current.id));
      await writeTicketEvent(tx, actor, { ticketId: current.id, type: "status_changed", field: "status", oldValue: "new", newValue: "open" });
    }
    // The first public reply by an agent or the AI meets first response.
    await syncSla(tx, actor, current.id);
    return { messageId: message.id };
  });
}

/**
 * Internal note, visible to agents only. AI drafts are internal notes written by the AI.
 *
 * Pass `db` to run inside a caller's transaction (the workflow engine does,
 * so a rule's run, its changes and its events commit or roll back together).
 * Everything here stays inside it: emails and jobs are only queued, never
 * run, until the caller commits.
 */
export async function addNote(
  actor: Actor,
  input: z.input<typeof AddNoteInput>,
  db: DbOrTx = getDb(),
): Promise<{ messageId: string; mentioned: { id: string; name: string }[] }> {
  const data = parseInput(AddNoteInput, input);
  assertCan(actor, "ticket.note");
  const body = messageBody(data);
  return db.transaction(async (tx) => {
    // Lock first, as for replies (lib/services/ticket-lock.ts).
    await lockTicketForUpdate(tx, { number: data.number });
    const current = await loadTicket(tx, actor, data.number);
    assertNotMerged(current);
    const [message] = await tx
      .insert(messages)
      .values({
        ticketId: current.id,
        channel: current.channel,
        direction: "out",
        visibility: "internal",
        authorType: authorTypeFor(actor),
        authorId: actor.type === "user" ? actor.id : null,
        bodyText: body.text,
        bodyHtmlSanitized: body.html,
      })
      .returning({ id: messages.id });
    // Notes keep their files inside the app; they're never emailed.
    const files = await claimFiles(tx, actor, { ticketId: current.id, messageId: message.id, attachmentIds: data.attachmentIds, imageIds: body.imageIds });
    await writeTicketEvent(tx, actor, {
      ticketId: current.id,
      type: "message_added",
      meta: {
        via: actor.type,
        messageId: message.id,
        direction: "out",
        visibility: "internal",
        authorType: authorTypeFor(actor),
        ...(files.length ? { attachments: files } : {}),
      },
    });
    // "@Kim Agent" in a person's note adds Kim to the ticket (and emails them once).
    let mentioned: { id: string; name: string }[] = [];
    if (actor.type === "user" && body.text.includes("@")) {
      const staff = await tx
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(inArray(users.role, ["agent", "admin"]));
      const ids = findMentions(body.text, staff).filter((id) => id !== actor.id);
      mentioned = await addCollaboratorsInTx(tx, actor, current, ids);
    }
    return { messageId: message.id, mentioned };
  });
}

/**
 * Run the emails and notifications a change queued. Server actions call this
 * from after(), so the agent's click returns right away; failures stay
 * pending and the sweep retries them (Rule 5).
 */
export async function runPendingWork(number: number, db: Db = getDb()): Promise<void> {
  const [ticket] = await db.select({ id: tickets.id }).from(tickets).where(eq(tickets.number, number));
  if (ticket) await runTicketJobs(ticket.id);
}

export { seedDemoTickets } from "./tickets-demo";
