import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Contract tests: the panel's API client against the real API (apps/api),
// started by test/contract/stack.mjs with a throwaway PostgreSQL and Redis.
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    environment: "node",
    include: ["test/contract/**/*.test.ts"],
    // Starting the stack compiles the API and runs its migrations.
    hookTimeout: 240000,
    testTimeout: 60000,
    pool: "forks",
    fileParallelism: false,
  },
});
