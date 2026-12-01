// @vitest-environment node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isFileLoadingAllowed, normalizePath, resolveConfig } from "vite";
import { expect, it } from "vitest";

it("keeps private runtime data outside Vite serving while allowing the shared package", async () => {
  const webRoot = fileURLToPath(new URL("../", import.meta.url));
  const repoRoot = path.resolve(webRoot, "../..");
  const config = await resolveConfig({ root: webRoot }, "serve");
  const defaults = await resolveConfig({ root: webRoot, configFile: false }, "serve");
  const allowed = (relativePath: string) =>
    isFileLoadingAllowed(config, normalizePath(path.join(repoRoot, relativePath)));

  expect(config.server.fs.deny).toEqual(expect.arrayContaining(defaults.server.fs.deny));
  expect(allowed(".data/paperforge.sqlite")).toBe(false);
  expect(allowed(".data/sandbox/paperforge.sqlite-wal")).toBe(false);
  expect(allowed(".data/sandbox/sources/synthetic-original")).toBe(false);
  expect(allowed(".data/sandbox/artifacts/synthetic-export")).toBe(false);
  expect(allowed("packages/shared/dist/index.js")).toBe(true);
});
