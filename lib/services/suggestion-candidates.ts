// Candidate retrieval for the AI "related" step (spec 8.1), as plain SQL.
//
// Kept apart from the service so the query can be unit tested without a
// database. Built-in Postgres only (websearch_to_tsquery over the generated
// tickets.search column), so it runs the same on Neon, the Docker Postgres
// and Azure Flexible Server.
//
// Who may be a candidate. The model sees each candidate's subject, summary
// and first message, and the agent sees "Looks like a duplicate of #96 ...",
// so a candidate must be a ticket the people who see the new ticket may see:
// - never confidential and never part of a runbook (tasks and HR runbook
//   tickets are not merged or split);
// - in the new ticket's department or one below it (everyone who sees the
//   new ticket through its department sees those too); a ticket with no
//   department only matches others with none;
// - open: not closed, not merged into another ticket;
// - older than the new ticket, so a pair is only ever suggested once, from
//   the newer side;
// - not already linked to the new ticket, and not a pair someone dismissed.
// Assignees and collaborators of the new ticket may still lack access to a
// candidate; tickets.suggestions hides those suggestions from them.

import { sql, type SQL } from "drizzle-orm";
import { teamSubtreeSql } from "@/lib/auth/ticket-access";

export const MAX_CANDIDATES = 8;
export const SAME_REQUESTER_DAYS = 14;
export const SAME_DOMAIN_DAYS = 3;
// Most words in a subject and summary say little; a dozen distinct ones is plenty.
const MAX_QUERY_WORDS = 12;

/**
 * Mailbox providers anyone can sign up to. Two people at gmail.com share
 * nothing, so these domains never count as "the same organization".
 */
export const PUBLIC_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "gmx.com",
  "gmx.de",
  "web.de",
  "mail.com",
  "yandex.com",
  "zoho.com",
]);

/** The requester's organization domain, or null for a personal mailbox or a broken address. */
export function organizationDomain(email: string): string | null {
  const domain = email.split("@")[1]?.trim().toLowerCase();
  if (!domain || !domain.includes(".")) return null;
  return PUBLIC_EMAIL_DOMAINS.has(domain) ? null : domain;
}

/**
 * The words of the subject and summary joined with "or", for
 * websearch_to_tsquery. Its default joins words with AND, which would need
 * every word of a long summary to match; any shared word should count
 * instead, ranked by how many match. Only letters and digits survive, so
 * nothing in the text can act as search syntax.
 */
export function searchQueryText(...parts: (string | null | undefined)[]): string {
  const words = parts
    .join(" ")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && w !== "or" && w !== "and");
  return [...new Set(words)].slice(0, MAX_QUERY_WORDS).join(" or ");
}

export type CandidateQueryInput = {
  ticketId: string;
  ticketNumber: number;
  requesterId: string;
  /** From organizationDomain(); null skips the same-domain rule. */
  domain: string | null;
  teamId: string | null;
  /** From searchQueryText(); empty skips the same-domain rule. */
  queryText: string;
};

/** The SQL that returns at most 8 candidates, newest first. */
export function candidateQuery(input: CandidateQueryInput): SQL {
  const team = input.teamId ? sql`t.team_id in ${teamSubtreeSql([input.teamId])}` : sql`t.team_id is null`;
  const sameDomain =
    input.domain && input.queryText
      ? sql`or (
          lower(split_part(u.email, '@', 2)) = ${input.domain}
          and t.created_at > now() - make_interval(days => ${SAME_DOMAIN_DAYS})
          and t.search @@ websearch_to_tsquery('english', ${input.queryText})
        )`
      : sql``;
  return sql`
    select t.id, t.number, t.subject, t.summary, t.created_at,
      (t.requester_id = ${input.requesterId}::uuid) as same_requester,
      coalesce((
        select left(m.body_text, 1000) from messages m
        where m.ticket_id = t.id and m.direction = 'in' and m.visibility = 'public'
        order by m.created_at asc limit 1
      ), '') as first_message
    from tickets t
    join users u on u.id = t.requester_id
    where t.id <> ${input.ticketId}::uuid
      and t.number < ${input.ticketNumber}
      and t.status <> 'closed'
      and t.merged_into_id is null
      and t.runbook_id is null
      and not t.confidential
      and ${team}
      and (
        (t.requester_id = ${input.requesterId}::uuid and t.created_at > now() - make_interval(days => ${SAME_REQUESTER_DAYS}))
        ${sameDomain}
      )
      and not exists (
        select 1 from ticket_links l
        where l.removed_at is null
          and ((l.source_id = t.id and l.target_id = ${input.ticketId}::uuid) or (l.source_id = ${input.ticketId}::uuid and l.target_id = t.id))
      )
      and not exists (
        select 1 from actions a
        where a.type in ('merge_tickets', 'link_tickets')
          and (a.payload->>'pairKey' = t.number || ':' || ${input.ticketNumber}::text
            or a.result->>'pairKey' = t.number || ':' || ${input.ticketNumber}::text)
      )
    order by t.created_at desc, t.number desc
    limit ${MAX_CANDIDATES}`;
}
