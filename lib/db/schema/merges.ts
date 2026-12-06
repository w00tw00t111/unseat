// The record of each merge, kept so a merge can be undone exactly (v1.3).
//
// A merge moves messages, attachments, recipients, people and tags from a
// secondary ticket onto the primary and closes the secondary. This row lists
// precisely what moved and what the secondary looked like before, so unmerge
// can move it all back and leave anything added after the merge in place.
// Lives in its own file because it points at both tickets and actions.

import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./columns";
import { actions } from "./content";
import { tickets } from "./tickets";
import { EVENT_ACTOR_TYPES } from "./enums";

/** One field the merge changed on the primary. */
export type MergeFieldChange = { field: string; old: unknown; new: unknown };

export const ticketMerges = pgTable(
  "ticket_merges",
  {
    id: id(),
    primaryId: uuid("primary_id")
      .notNull()
      .references(() => tickets.id),
    secondaryId: uuid("secondary_id")
      .notNull()
      .references(() => tickets.id),
    actorType: text("actor_type", { enum: EVENT_ACTOR_TYPES }).notNull(),
    actorId: text("actor_id"),
    // Set when the merge came from an approved suggestion.
    actionId: uuid("action_id").references(() => actions.id),
    movedMessageIds: uuid("moved_message_ids").array().notNull().default(sql`'{}'::uuid[]`),
    // Includes inline images.
    movedAttachmentIds: uuid("moved_attachment_ids").array().notNull().default(sql`'{}'::uuid[]`),
    addedRecipients: text("added_recipients").array().notNull().default(sql`'{}'::text[]`),
    addedCollaborators: uuid("added_collaborators").array().notNull().default(sql`'{}'::uuid[]`),
    addedTags: text("added_tags").array().notNull().default(sql`'{}'::text[]`),
    fieldChanges: jsonb("field_changes").$type<MergeFieldChange[]>().notNull().default([]),
    // Status, assignee, AI state and the SLA snapshot of the secondary before the merge.
    secondaryBefore: jsonb("secondary_before").$type<Record<string, unknown>>().notNull().default({}),
    // Requester notices sent by this merge.
    notificationMessageIds: uuid("notification_message_ids").array().notNull().default(sql`'{}'::uuid[]`),
    unmergedAt: timestamp("unmerged_at", { withTimezone: true }),
    unmergedByType: text("unmerged_by_type", { enum: EVENT_ACTOR_TYPES }),
    unmergedBy: text("unmerged_by"),
    ...timestamps(),
  },
  (t) => [
    // A ticket can be merged only once at a time; unmerging frees it again.
    uniqueIndex("ticket_merges_active_secondary_uidx").on(t.secondaryId).where(sql`${t.unmergedAt} is null`),
    index("ticket_merges_primary_idx").on(t.primaryId),
  ],
);
