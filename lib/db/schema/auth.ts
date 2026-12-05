// Tables used by Better Auth (sign-in, sessions, magic links).
//
// Column shapes follow Better Auth 1.7's core schema. We extend the user table
// with our own columns (role, external_id, custom) instead of keeping a second
// "profiles" table, so every person (admin, agent, requester) is one row.
// Requesters are created from inbound email and have no account row, which
// means they have no password and can't sign in.

import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./columns";
import { USER_ROLES } from "./enums";

export const users = pgTable(
  "users",
  {
    id: id(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    role: text("role", { enum: USER_ROLES }).notNull().default("requester"),
    // Reserved for Microsoft Entra ID sign-in later.
    externalId: text("external_id"),
    // Values for custom user fields (field_definitions with entity = 'user').
    custom: jsonb("custom").$type<Record<string, unknown>>().notNull().default({}),
    ...timestamps(),
  },
  (t) => [
    check("users_role_check", sql`${t.role} in ('admin', 'agent', 'requester')`),
    index("users_role_idx").on(t.role),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ...timestamps(),
  },
  (t) => [index("sessions_user_id_idx").on(t.userId)],
);

export const accounts = pgTable(
  "accounts",
  {
    id: id(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    // Password hash for email/password sign-in (never the plain password).
    password: text("password"),
    ...timestamps(),
  },
  (t) => [index("accounts_user_id_idx").on(t.userId)],
);

// Short-lived tokens: magic links, email verification, password reset.
export const verifications = pgTable(
  "verifications",
  {
    id: id(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (t) => [index("verifications_identifier_idx").on(t.identifier)],
);

// Better Auth's own sign-in rate limits, stored in Postgres because in-memory
// counters reset on every serverless instance. (Our app counters live in
// rate_limits; Better Auth needs its own column shape.)
export const authRateLimits = pgTable("auth_rate_limits", {
  id: id(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  // Milliseconds since epoch, as Better Auth expects.
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
  ...timestamps(),
});
