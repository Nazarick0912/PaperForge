import { availableParallelism } from "node:os";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    setupFiles: ["./src/tests/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.ts"],
    // Stylesheet text a test asks for with ?raw. Other CSS imports stay empty.
    css: { include: [/\.css\?raw$/] },
    // Starting many jsdom workers at once on Windows can starve React Testing Library's timers.
    // Use one worker per four threads, from 2 to 4. Hosted runners have 4 vCPUs and get 2.
    ...(process.platform === "win32"
      ? { maxWorkers: Math.max(2, Math.min(4, Math.floor(availableParallelism() / 4))) }
      : {}),
  },
});
