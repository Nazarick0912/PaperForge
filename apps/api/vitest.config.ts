import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Give SQLite + loopback HTTP integration tests justified headroom on hosted CI runners
    // without changing local defaults or any production/behavioral deadlines.
    ...(process.env.CI === "true" ? { testTimeout: 60_000, hookTimeout: 60_000 } : {}),
    // Bound worker concurrency on Windows (both local high-core workstations and hosted CI)
    // to prevent NTFS/SQLite handle contention, child-process spawn storms, and CPU starvation
    // across parallel database/PDF/subprocess test files without altering timeouts or Linux/macOS.
    ...(process.platform === "win32" ? { maxWorkers: 2 } : {}),
  },
});
