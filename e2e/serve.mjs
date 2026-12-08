// Starts the app for end-to-end tests, the way production runs it.
//
// 1. Recreates a throwaway database (unseat_e2e) and applies migrations.
// 2. Builds the app into its own folder (.next-e2e), so it never clashes
//    with a dev server.
// 3. Starts the standalone server.js with test-only settings: the keyless
//    mock AI provider, email written to a local outbox instead of sent, and
//    files stored on local disk.
//
// Usage (Playwright runs this for you): node e2e/serve.mjs <port>

import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";

const port = process.argv[2] || "3100";
const adminUrl = process.env.E2E_DATABASE_URL || process.env.TEST_DATABASE_URL;
if (!adminUrl) {
  console.error(
    "Set E2E_DATABASE_URL to a Postgres where the user may create databases, " +
      "e.g. postgres://unseat:unseat@localhost:5432/unseat",
  );
  process.exit(1);
}

// Everything a run touches is named after its port, so parallel runs never
// share a database, build folder or outbox.
const DB_NAME = `unseat_e2e_${port}`;
const DIST = `.next-e2e-${port}`;
const DATA = path.resolve(`.data/e2e-${port}`);

// 1. Fresh database, so every run starts from an empty helpdesk.
const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
await admin.unsafe(`drop database if exists ${DB_NAME} with (force)`);
await admin.unsafe(`create database ${DB_NAME}`);
await admin.end();
const dbUrl = new URL(adminUrl);
dbUrl.pathname = `/${DB_NAME}`;

// Test-only settings. None of these are secrets.
const env = {
  ...process.env,
  NODE_ENV: "production",
  DATABASE_URL: dbUrl.toString(),
  DATABASE_URL_UNPOOLED: "",
  VERCEL: "",
  NEXT_DIST_DIR: DIST,
  APP_URL: `http://localhost:${port}`,
  APP_SECRET: "e2e-only-app-secret-0123456789abcdef",
  AI_PROVIDER: "mock",
  EMAIL_DRIVER: "capture",
  EMAIL_OUTBOX_DIR: path.join(DATA, "outbox"),
  BLOB_DRIVER: "local",
  BLOB_LOCAL_DIR: path.join(DATA, "blob"),
  ALLOW_DEV_INBOUND: "1",
  CRON_SECRET: "e2e-only-cron-secret",
  // Open tickets check who else is here every second, so presence tests are quick.
  PRESENCE_INTERVAL_MS: "1000",
  PORT: port,
  HOSTNAME: "127.0.0.1",
};
rmSync(DATA, { recursive: true, force: true });

// One fixed command line (no user input), run through the shell so `npx` resolves on Windows too.
function run(commandLine) {
  const result = spawnSync(commandLine, { env, stdio: "inherit", shell: true });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run("node db/migrate.mjs");

// 2. Production build. Skip it with E2E_SKIP_BUILD=1 when iterating on tests.
if (!process.env.E2E_SKIP_BUILD || !existsSync(path.join(DIST, "standalone"))) {
  run("npx next build");
}

// standalone/ holds the server only; static files and public/ are copied in,
// exactly as the Dockerfile does.
const standalone = path.join(DIST, "standalone");
cpSync(path.join(DIST, "static"), path.join(standalone, DIST, "static"), { recursive: true });
cpSync("public", path.join(standalone, "public"), { recursive: true });

// 3. Start the server. Playwright waits for /api/health, then runs the tests.
const server = spawn("node", [path.join(standalone, "server.js")], { env, stdio: "inherit" });
const stop = () => server.kill();
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
server.on("exit", (code) => process.exit(code ?? 0));
