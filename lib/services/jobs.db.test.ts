// The sweep's retry queue against a real Postgres: due jobs run, jobs that
// are not due yet are left alone, and a failing job is pushed back with a
// backoff instead of being retried in a tight loop.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, type Db } from "@/lib/db/client";
import { jobs } from "@/lib/db/schema";
import { createTempDatabase } from "@/test/temp-database";

const run = promisify(execFile);

describe("runDueJobs", () => {
  let temp: Awaited<ReturnType<typeof createTempDatabase>>;
  let db: Db;
  let service: typeof import("./jobs");

  beforeAll(async () => {
    temp = await createTempDatabase();
    await run("node", ["db/migrate.mjs"], { env: { ...process.env, DATABASE_URL: temp.url, DATABASE_URL_UNPOOLED: "", VERCEL: "" } });
    process.env.DATABASE_URL = temp.url;
    process.env.EMAIL_DRIVER = "capture";
    service = await import("./jobs");
    db = (await import("@/lib/db/client")).getDb();
  });

  afterAll(async () => {
    await closeDb();
    await temp?.drop();
  });

  it("retries due jobs with backoff and skips jobs that are not due", async () => {
    // An email.send job pointing at a message that does not exist: it fails.
    const missing = "00000000-0000-4000-8000-000000000000";
    const [due] = await db
      .insert(jobs)
      .values({ type: "email.send", payload: { messageId: missing }, idempotencyKey: "test:due" })
      .returning();
    const [later] = await db
      .insert(jobs)
      .values({
        type: "email.send",
        payload: { messageId: missing },
        idempotencyKey: "test:later",
        runAfter: new Date(Date.now() + 3_600_000),
      })
      .returning();

    const first = await service.runDueJobs();
    expect(first.checked).toBe(1);
    expect(first.outcomes).toEqual({ retry: 1 });

    const [afterFail] = await db.select().from(jobs).where(eq(jobs.id, due.id));
    expect(afterFail.status).toBe("pending");
    expect(afterFail.attempts).toBe(1);
    expect(afterFail.lastError).toBeTruthy();
    expect(afterFail.runAfter.getTime()).toBeGreaterThan(Date.now());

    // Running the sweep again right away does nothing: safe to call twice.
    const second = await service.runDueJobs();
    expect(second.checked).toBe(0);

    const [untouched] = await db.select().from(jobs).where(eq(jobs.id, later.id));
    expect(untouched.attempts).toBe(0);
  });
});
