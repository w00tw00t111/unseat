// End-to-end tests: a real browser against the production build.
//
// `npm run e2e` builds the app, starts the standalone server (the same
// server.js the Docker image runs) on a fresh database, and runs e2e/*.spec.ts.
// It needs E2E_DATABASE_URL: a Postgres where the user may create databases
// (docker compose's db service works). See e2e/serve.mjs.

import { defineConfig, devices } from "@playwright/test";

// E2E_PORT lets several people (or CI jobs) run e2e side by side: the port
// also names the database and build folder (see e2e/serve.mjs).
const PORT = Number(process.env.E2E_PORT || 3100);

export default defineConfig({
  testDir: "./e2e",
  outputDir: `test-results/e2e-${PORT}`,
  // One server and one database, so tests run one at a time in a fixed order.
  workers: 1,
  fullyParallel: false,
  // A failure is reported, never retried away.
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `node e2e/serve.mjs ${PORT}`,
    url: `http://localhost:${PORT}/api/health`,
    // Building takes a while, especially the first time.
    timeout: 600_000,
    // Never attach to a server someone else started: it may run other code
    // against another database.
    reuseExistingServer: false,
    stdout: "pipe",
  },
});
