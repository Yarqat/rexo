import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  // Unit tests only. The contract tests need the real API and have their own config.
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
