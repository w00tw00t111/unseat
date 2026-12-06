// Teams (departments), up to three levels deep (IT > Infrastructure > Network).
//
// Agents see only the tickets of their own teams and those teams' sub-teams,
// plus tickets assigned to them or shared with them; admins see everything.
// The one access rule lives in lib/auth; these tables only record the tree
// and who is in each team. Archive teams, never delete them: old tickets and
// reports still name them.

import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { id, timestamps } from "./columns";
import { users } from "./auth";
import { TEAM_ROLES } from "./enums";

export const teams = pgTable(
  "teams",
  {
    id: id(),
    name: text("name").notNull(),
    // Null for a top-level team. Depth (at most 3) and cycles are checked in
    // lib/services/teams.ts.
    parentId: uuid("parent_id").references((): AnyPgColumn => teams.id),
    // New tickets land in the default team. Exactly one active team has it.
    isDefault: boolean("is_default").notNull().default(false),
    position: integer("position").notNull().default(0),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index("teams_parent_idx").on(t.parentId),
    uniqueIndex("teams_one_default_uidx").on(t.isDefault).where(sql`${t.isDefault}`),
    check("teams_name_length", sql`char_length(${t.name}) between 1 and 80`),
    check("teams_not_own_parent", sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
  ],
);

// Who is in each team. A lead gets the team's SLA escalations.
export const teamMembers = pgTable(
  "team_members",
  {
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role", { enum: TEAM_ROLES }).notNull().default("member"),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.userId] }),
    index("team_members_user_idx").on(t.userId),
    check("team_members_role_check", sql`${t.role} in ('member', 'lead')`),
  ],
);
