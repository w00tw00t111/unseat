// DB tests: run against a real Postgres. Run with `npm run test:db`.
// Needs TEST_DATABASE_URL pointing at a server where the user may create
// databases (docker compose's db service works). Each test file creates its
// own throwaway database, so tests never touch your real data.
//
// Standalone on purpose: merging with vitest.config.ts would also merge its
// `exclude` list, which skips every *.db.test.ts file.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
      "server-only": fileURLToPath(new URL("./test/server-only-stub.ts", import.meta.url)),
    },
  },
  test: {
    include: ["**/*.db.test.ts"],
    exclude: ["node_modules/**", ".next/**"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
