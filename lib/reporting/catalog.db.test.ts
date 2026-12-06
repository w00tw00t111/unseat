// The catalog (lib/reporting/catalog.ts) must describe the views exactly as
// the migrations create them: same views, same columns, same order, same
// types. Migrates a fresh database and compares with information_schema.
// The generated custom field columns of ticket_custom are left out: they
// depend on the install's fields (lib/reporting/custom-view.ts tests them).

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTempDatabase } from "@/test/temp-database";
import { CATALOG, type PgType, qualifiedName } from "./catalog";

const run = promisify(execFile);

/** information_schema's type names, shortened the way the catalog writes them. */
function catalogType(dataType: string, udtName: string): PgType | string {
  if (dataType === "timestamp with time zone") return "timestamptz";
  if (dataType === "ARRAY") return udtName === "_text" ? "text[]" : `${udtName.slice(1)}[]`;
  return dataType;
}

describe("reporting catalog", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let sql: postgres.Sql;
  let live: Map<string, { name: string; type: string }[]>;

  beforeAll(async () => {
    temp = await createTempDatabase();
    // Strip VERCEL so the "preview deploy" skip never triggers in tests.
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    sql = postgres(temp.url, { max: 1, onnotice: () => {} });
    const rows = await sql<{ table_schema: string; table_name: string; column_name: string; data_type: string; udt_name: string }[]>`
      select c.table_schema, c.table_name, c.column_name, c.data_type, c.udt_name
      from information_schema.columns c
      where c.table_schema in ('reporting', 'reporting_pii')
      order by c.table_schema, c.table_name, c.ordinal_position`;
    live = new Map();
    for (const r of rows) {
      const key = `${r.table_schema}.${r.table_name}`;
      if (!live.has(key)) live.set(key, []);
      live.get(key)!.push({ name: r.column_name, type: catalogType(r.data_type, r.udt_name) });
    }
  });

  afterAll(async () => {
    await sql?.end();
    await temp?.drop();
  });

  it("lists exactly the views the migrations create", async () => {
    const views = await sql<{ name: string }[]>`
      select table_schema || '.' || table_name as name from information_schema.views
      where table_schema in ('reporting', 'reporting_pii') order by 1`;
    expect(CATALOG.map(qualifiedName).sort()).toEqual(views.map((v) => v.name));
  });

  for (const view of CATALOG) {
    it(`${qualifiedName(view)} has the catalog's columns, in order, with the catalog's types`, () => {
      const columns = live.get(qualifiedName(view)) ?? [];
      // ticket_custom: only the fixed columns; the rest are one per custom field.
      const compared = view.dynamicColumnsAfter ? columns.slice(0, view.columns.length) : columns;
      expect(compared).toEqual(view.columns.map((c) => ({ name: c.name, type: c.type })));
    });
  }
});
