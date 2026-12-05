// DB tests: run against a real Postgres. Run with `npm run test:db`.
// Needs TEST_DATABASE_URL pointing at a server where the user may create
// databases (docker compose's db service works). Each test file creates its
// own throwaway database, so tests never touch your real data.
import { defineConfig, mergeConfig } from "vitest/config";
import unit from "./vitest.config";

export default mergeConfig(
  unit,
  defineConfig({
    test: {
      include: ["**/*.db.test.ts"],
      exclude: ["node_modules/**", ".next/**"],
      testTimeout: 60_000,
      hookTimeout: 60_000,
    },
  }),
);
