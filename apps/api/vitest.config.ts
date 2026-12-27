import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

// These suites do real NTFS/SQLite, loopback HTTP or process work. Keep short
// defaults for other local tests and leave the deadlines being tested intact.
const integration = [
  "accounts",
  "dev-supervisor",
  "hybrid-ingestion",
  "hydrogen-exam-integration",
  "local-persistence",
  "migration-reconciliation",
  "openai-compatible",
  "pdf-visual-assets",
  "pdf-worker-supervision",
  "slide-generation-routes",
  "source-library",
  "vision-accounting",
  "vision-provider",
  "visual-reading",
].map((suite) => `tests/${suite}.test.ts`);
const include = ["tests/**/*.test.ts"];
const ioBudget = { testTimeout: 60_000, hookTimeout: 60_000 };

export default defineConfig({
  test: {
    environment: "node",
    ...(process.env.CI === "true"
      ? { include, ...ioBudget }
      : {
          projects: [
            { test: { name: "integration", include: integration, ...ioBudget } },
            { test: { name: "other", include, exclude: integration } },
          ],
        }),
    // Many files here open SQLite on NTFS or start PDF workers, servers and Chrome, so on
    // Windows one worker per four threads, from 2 to 4. Hosted runners have 4 vCPUs and get 2.
    // They failed with 4.
    ...(process.platform === "win32"
      ? { maxWorkers: Math.max(2, Math.min(4, Math.floor(availableParallelism() / 4))) }
      : {}),
  },
});
