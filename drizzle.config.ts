// drizzle-kit reads this to generate SQL migrations from lib/db/schema.
// Run `npm run db:generate` after changing the schema, then commit the new
// file in db/migrations. Migrations are applied by db/migrate.mjs, not drizzle-kit.

import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./lib/db/schema/index.ts",
  out: "./db/migrations",
  dbCredentials: {
    // Only used by `drizzle-kit studio`. Neon's unpooled URL avoids PgBouncer.
    url: process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL ?? "",
  },
});
