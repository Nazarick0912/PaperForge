import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Give SQLite + loopback HTTP integration tests justified headroom on hosted CI runners
    // without changing local defaults or any production/behavioral deadlines.
    ...(process.env.CI === "true" ? { testTimeout: 25_000 } : {}),
    // Bound worker concurrency on hosted Windows CI runners to prevent NTFS/SQLite
    // handle contention and CPU starvation across parallel database-heavy test files.
    ...(process.platform === "win32" && process.env.CI === "true" ? { maxWorkers: 2 } : {}),
  },
});
