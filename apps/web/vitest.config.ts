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
    // Bound worker concurrency on Windows to prevent parallel jsdom initialization storms
    // from starving React Testing Library / Vitest test timers on high-core Windows hosts
    // without altering test assertions, timeouts, or non-Windows behavior.
    ...(process.platform === "win32" ? { maxWorkers: 2 } : {}),
  },
});
