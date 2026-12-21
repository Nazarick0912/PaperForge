import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Bound worker concurrency on hosted Windows CI runners to prevent NTFS/SQLite
    // handle contention and CPU starvation across parallel database-heavy test files.
    ...(process.platform === "win32" && process.env.CI === "true" ? { maxWorkers: 2 } : {}),
  },
});
