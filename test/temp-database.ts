// Creates a throwaway Postgres database for one DB test file, and drops it after.

import { randomBytes } from "node:crypto";
import postgres from "postgres";

export function requireTestDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      "TEST_DATABASE_URL is not set. Start Postgres (docker compose up db) and set it, e.g. " +
        "postgres://unseat:unseat@localhost:5432/unseat",
    );
  }
  return url;
}

export async function createTempDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const adminUrl = requireTestDatabaseUrl();
  const name = `unseat_test_${randomBytes(4).toString("hex")}`;
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;

  return {
    url: url.toString(),
    drop: async () => {
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end();
    },
  };
}
