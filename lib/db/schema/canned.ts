// Canned responses: saved replies an agent inserts into the reply box.
//
// Three scopes: everyone, one department (also shown to its sub-departments)
// and personal (only the person who saved it, admins included). Only admins
// change shared ones; anyone keeps their own. Archived, never deleted, like
// the other things admins curate.

import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./columns";
import { users } from "./auth";
import { teams } from "./teams";
import { CANNED_SCOPES, CANNED_USE_FOR } from "./enums";

export const cannedResponses = pgTable(
  "canned_responses",
  {
    id: id(),
    title: text("title").notNull(),
    // Free text ("Passwords", "Hardware"), offered back as suggestions.
    category: text("category"),
    // Typed after "/" in the reply box to insert it quickly.
    shortcut: text("shortcut"),
    // Cleaned HTML from the same editor replies use. Placeholders such as
    // {{requester.first_name | "there"}} are filled in when it's inserted.
    bodyHtml: text("body_html").notNull(),
    // The words alone, for search.
    bodyText: text("body_text").notNull().default(""),
    scope: text("scope", { enum: CANNED_SCOPES }).notNull(),
    teamId: uuid("team_id").references(() => teams.id),
    // Whose personal response this is. Their responses go when they do.
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    useFor: text("use_for", { enum: CANNED_USE_FOR }).notNull().default("both"),
    useCount: integer("use_count").notNull().default(0),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    // Its owner asked admins to share this personal response with others.
    suggestedAt: timestamp("suggested_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index("canned_responses_scope_idx").on(t.scope, t.teamId),
    index("canned_responses_owner_idx").on(t.ownerId),
    check("canned_responses_scope_check", sql`${t.scope} in ('everyone', 'team', 'personal')`),
    check("canned_responses_use_for_check", sql`${t.useFor} in ('reply', 'note', 'both')`),
    check("canned_responses_title_length", sql`char_length(${t.title}) between 1 and 120`),
    // Each scope carries exactly what it needs: a team, an owner, or neither.
    check(
      "canned_responses_scope_shape",
      sql`(${t.scope} = 'team') = (${t.teamId} is not null) and (${t.scope} = 'personal') = (${t.ownerId} is not null)`,
    ),
  ],
);

// Each person's own use of a response: starred (shown first) and when they
// last inserted it (their "Recent" list).
export const cannedResponsePrefs = pgTable(
  "canned_response_prefs",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    responseId: uuid("response_id")
      .notNull()
      .references(() => cannedResponses.id, { onDelete: "cascade" }),
    favorite: boolean("favorite").notNull().default(false),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.responseId] })],
);
