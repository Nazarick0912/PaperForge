import { serve } from "@hono/node-server";
import { createApp } from "../dist/app.js";
import { parseEnv } from "../dist/config/env.js";
import { openLocalPersistence } from "../dist/infrastructure/database/index.js";
import { createIngestionRuntime } from "../dist/ingestion-runtime.js";
import { createAuthService, seedAccounts } from "../dist/services/auth.js";
import {
  assertFrontendBuildExists,
  resolveRepoRoot,
  resolveWebDistDir,
} from "../dist/middleware/frontend.js";

/**
 * Compiled offline verifier server runner (`PF-04.4-B3` Section 9).
 *
 * Receives the controlled loopback Gemini endpoint strictly over parent-child IPC (never via a
 * production environment variable or CLI flag) and serves the compiled integrated app against an
 * isolated temporary `.data` directory so the parent verifier can verify real process restart.
 */
let server;
let persistence;
let jobs;

async function shutdown() {
  if (server) {
    await new Promise((resolve) => server.close(() => resolve()));
    server = undefined;
  }
  if (jobs) {
    await jobs.shutdown();
    jobs = undefined;
  }
  if (persistence) {
    persistence.close();
    persistence = undefined;
  }
  process.exit(0);
}

process.on("message", async (msg) => {
  if (!msg || typeof msg !== "object") {
    return;
  }
  if (msg.type === "verify:shutdown") {
    void shutdown();
    return;
  }
  if (msg.type === "verify:start") {
    const repoRoot = resolveRepoRoot();
    const frontendDistDir = assertFrontendBuildExists(resolveWebDistDir(), {
      expectedRepoRoot: repoRoot,
    });
    const env = parseEnv({
      ...process.env,
      NODE_ENV: "production",
    });
    const local = openLocalPersistence(repoRoot, env.DATA_DIR);
    persistence = local;
    await seedAccounts(env, local.repositories);
    const runtime = createIngestionRuntime({
      env,
      local,
      testVisionEndpointBaseUrl: msg.testVisionEndpointBaseUrl,
    });
    jobs = runtime.jobs;
    const app = createApp(env, {
      auth: createAuthService(local.repositories),
      frontendDistDir,
      frontendOptions: { expectedRepoRoot: repoRoot },
      ingestion: runtime.routeDependencies,
    });
    server = serve(
      {
        fetch: app.fetch,
        hostname: env.HOST,
        port: env.PORT,
      },
      (info) => {
        process.send?.({
          type: "verify:ready",
          token: msg.token,
          host: info.address,
          port: info.port,
        });
      },
    );
  }
});
