import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  APPROVED_EXAM_RUN_CAP_MICROMYR,
  APPROVED_MONTHLY_APPLICATION_CAP_MICROMYR,
  EnvValidationError,
  isSensitiveCredentialEnvKey,
  loadApiEnvFile,
  parseEnv,
  resolveApiEnvFilePath,
  resolveBlueprintExtractionRuntimeConfig,
  resolveEducationalExamRuntimeConfig,
  resolveVisionRuntimeConfig,
  sanitizeVisionSecrets,
} from "../src/config/env.js";
import { createNativePdfDocumentExtractor } from "../src/services/documents/pdf/supervisor.js";
import { buildSyntheticPdf, pdfTextOp } from "./helpers/synthetic-pdf.js";

const expectedDevAccounts = {
  PAPERFORGE_ADMIN_EMAIL: "admin@paperforge.local",
  PAPERFORGE_ADMIN_PASSWORD: "AdminPass123!",
  PAPERFORGE_DEV_EDUCATOR_EMAIL: "educator@paperforge.local",
  PAPERFORGE_DEV_EDUCATOR_PASSWORD: "Educator123!",
};
describe("Environment configuration parsing", () => {
  it("requires a key and an exclusive opt-in for Free Tier slides without funded settings", () => {
    const freeTier = { PAPERFORGE_SLIDES_GEMINI_FREE_TIER_ENABLED: "true" };
    expect(() => parseEnv(freeTier)).toThrow(/GEMINI_API_KEY/);
    const configured = { ...freeTier, GEMINI_API_KEY: "fake-test-key" };
    const parsed = parseEnv(configured);
    expect(parsed.PAPERFORGE_SLIDES_GEMINI_FREE_TIER_ENABLED).toBe(true);
    expect(parsed.PAPERFORGE_AI_USD_TO_MYR).toBeUndefined();
    expect(parsed.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR).toBeUndefined();
    expect(() =>
      parseEnv({
        ...configured,
        PAPERFORGE_SLIDES_GEMINI_LIVE_ENABLED: "true",
      }),
    ).toThrow(/Select only one Gemini mode/);
  });

  it("applies approved defaults when settings are omitted", () => {
    const parsed = parseEnv({});

    expect(parsed).toEqual({
      HOST: "127.0.0.1",
      PORT: 3000,
      NODE_ENV: "development",
      ...expectedDevAccounts,
    });
  });

  it("treats blank account settings as unset", () => {
    const blanks = {
      PAPERFORGE_ADMIN_EMAIL: "",
      PAPERFORGE_ADMIN_PASSWORD: "",
      PAPERFORGE_DEV_EDUCATOR_EMAIL: "",
      PAPERFORGE_DEV_EDUCATOR_PASSWORD: "",
    };

    expect(parseEnv({ ...blanks, NODE_ENV: "development" })).toMatchObject(expectedDevAccounts);
    const production = parseEnv({ ...blanks, NODE_ENV: "production" });
    for (const key of Object.keys(blanks) as Array<keyof typeof blanks>) {
      expect(production[key]).toBeUndefined();
    }
  });

  it.each(["development", "test", "production"] as const)(
    "accepts explicit valid settings with NODE_ENV=%s",
    (nodeEnv) => {
      const parsed = parseEnv({
        HOST: "127.0.0.1",
        PORT: "3000",
        NODE_ENV: nodeEnv,
      });

      expect(parsed).toEqual({
        ...(nodeEnv === "production" ? {} : expectedDevAccounts),
        HOST: "127.0.0.1",
        PORT: 3000,
        NODE_ENV: nodeEnv,
      });
    },
  );

  it.each([
    ["1", 1],
    ["3001", 3001],
    ["8080", 8080],
    ["65535", 65535],
  ])("accepts valid alternate port %s", (rawPort, expectedPort) => {
    const parsed = parseEnv({ PORT: rawPort });

    expect(parsed.PORT).toBe(expectedPort);
  });

  it.each([
    ["non-numeric string", "abc"],
    ["trailing non-digits", "3000abc"],
    ["scientific notation", "1e3"],
    ["NaN", "NaN"],
    ["empty string", ""],
    ["whitespace only", "   "],
    ["padded digits", " 3000 "],
    ["leading zero", "03000"],
    ["fractional port", "3000.5"],
    ["decimal zero port", "3000.0"],
    ["zero port", "0"],
    ["negative port", "-1"],
    ["above max port", "65536"],
    ["far above max port", "99999"],
  ])("rejects invalid explicit PORT (%s: %j)", (_label, invalidPort) => {
    expect(() => parseEnv({ PORT: invalidPort })).toThrow(EnvValidationError);
  });

  it.each([
    ["wildcard IPv4", "0.0.0.0"],
    ["LAN IPv4", "192.168.1.10"],
    ["hostname localhost", "localhost"],
    ["IPv6 loopback", "::1"],
    ["empty string", ""],
    ["padded loopback", " 127.0.0.1 "],
  ])("rejects non-loopback or invalid HOST (%s: %j)", (_label, invalidHost) => {
    expect(() => parseEnv({ HOST: invalidHost })).toThrow(EnvValidationError);
  });

  it.each([
    ["empty string", ""],
    ["staging", "staging"],
    ["short alias dev", "dev"],
    ["uppercase PRODUCTION", "PRODUCTION"],
  ])("rejects invalid NODE_ENV (%s: %j)", (_label, invalidNodeEnv) => {
    expect(() => parseEnv({ NODE_ENV: invalidNodeEnv })).toThrow(EnvValidationError);
  });

  it.each([".data", ".data/sandbox-03", ".data/workspaces/Archive_2026"])(
    "accepts repository-relative DATA_DIR %s",
    (dataDir) => {
      expect(parseEnv({ DATA_DIR: dataDir }).DATA_DIR).toBe(dataDir);
    },
  );

  it.each(["", "   ", "../outside", "/.data", "C:/outside", ".data/../outside", ".data/NUL"])(
    "rejects invalid DATA_DIR %j",
    (dataDir) => {
      expect(() => parseEnv({ DATA_DIR: dataDir })).toThrow(EnvValidationError);
    },
  );

  it("ignores unrelated environment keys without exposing them in parsed output", () => {
    const parsed = parseEnv({
      HOST: "127.0.0.1",
      PORT: "3005",
      NODE_ENV: "test",
      PATH: "/usr/local/bin",
      UNRELATED_SECRET: "do-not-include",
    });

    expect(parsed).toEqual({
      HOST: "127.0.0.1",
      PORT: 3005,
      NODE_ENV: "test",
      ...expectedDevAccounts,
    });
    expect("UNRELATED_SECRET" in parsed).toBe(false);
    expect("PATH" in parsed).toBe(false);
  });
});

describe("Optional API .env file loading", () => {
  const tempDirs: string[] = [];
  const originalEnvSnapshot: Record<string, string | undefined> = {};
  const trackedKeys = ["PAPERFORGE_TEST_ENV_KEY", "PAPERFORGE_TEST_PRECEDENCE_KEY"] as const;

  afterEach(() => {
    for (const key of trackedKeys) {
      if (Object.hasOwn(originalEnvSnapshot, key)) {
        const previous = originalEnvSnapshot[key];
        if (previous === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = previous;
        }
        delete originalEnvSnapshot[key];
      } else {
        delete process.env[key];
      }
    }

    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("resolves apps/api/.env consistently from the package location", () => {
    const envPath = resolveApiEnvFilePath();

    expect(path.basename(envPath)).toBe(".env");
    expect(path.basename(path.dirname(envPath))).toBe("api");
  });

  it("returns false without throwing when the optional .env file does not exist", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "paperforge-api-env-"));
    tempDirs.push(dir);

    const missingPath = path.join(dir, ".env");

    expect(loadApiEnvFile(missingPath)).toBe(false);
  });

  it("loads variables from an isolated .env file while preserving explicit process.env precedence", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "paperforge-api-env-"));
    tempDirs.push(dir);

    for (const key of trackedKeys) {
      originalEnvSnapshot[key] = process.env[key];
    }

    delete process.env.PAPERFORGE_TEST_ENV_KEY;
    process.env.PAPERFORGE_TEST_PRECEDENCE_KEY = "from-process-env";

    const envFilePath = path.join(dir, ".env");
    writeFileSync(
      envFilePath,
      [
        "PAPERFORGE_TEST_ENV_KEY=from-dotenv",
        "PAPERFORGE_TEST_PRECEDENCE_KEY=from-dotenv-ignored",
      ].join("\n"),
      "utf8",
    );

    const loaded = loadApiEnvFile(envFilePath);

    expect(loaded).toBe(true);
    expect(process.env.PAPERFORGE_TEST_ENV_KEY).toBe("from-dotenv");
    expect(process.env.PAPERFORGE_TEST_PRECEDENCE_KEY).toBe("from-process-env");
  });

  it("throws on unexpected file-access errors instead of silently ignoring them", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "paperforge-api-env-"));
    tempDirs.push(dir);

    expect(() => loadApiEnvFile(dir)).toThrow();
  });
});

describe("Server-side vision configuration and credential isolation (PF-04.4-B2)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("defaults safely to native-only without credentials and accepts blank placeholder values", () => {
    const parsed = parseEnv({
      PAPERFORGE_VISION_MODE: "",
      PAPERFORGE_GEMINI_LIVE_ENABLED: "",
      GEMINI_API_KEY: "",
      PAPERFORGE_VISION_USD_TO_MYR: "",
      PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "",
    });
    const vision = resolveVisionRuntimeConfig(parsed);

    expect(vision).toEqual({
      mode: "native-only",
      geminiLiveEnabled: false,
      safeSnapshot: {
        mode: "native-only",
        geminiLiveEnabled: false,
        geminiApiKeyPresent: false,
      },
    });
  });

  it("never infers live mode merely because GEMINI_API_KEY is present", () => {
    const syntheticKey = "paperforge-synthetic-unused-key-01";
    const parsed = parseEnv({
      GEMINI_API_KEY: syntheticKey,
    });
    const vision = resolveVisionRuntimeConfig(parsed);

    expect(vision.mode).toBe("native-only");
    expect(vision.geminiLiveEnabled).toBe(false);
    expect(vision.safeSnapshot.geminiApiKeyPresent).toBe(true);
    expect(JSON.stringify(vision.safeSnapshot)).not.toContain(syntheticKey);
  });

  it("allows mock mode in development and test, and rejects mock mode in production", () => {
    const devParsed = parseEnv({ NODE_ENV: "development", PAPERFORGE_VISION_MODE: "mock" });
    expect(resolveVisionRuntimeConfig(devParsed).mode).toBe("mock");

    const testParsed = parseEnv({ NODE_ENV: "test", PAPERFORGE_VISION_MODE: "mock" });
    expect(resolveVisionRuntimeConfig(testParsed).mode).toBe("mock");

    expect(() => parseEnv({ NODE_ENV: "production", PAPERFORGE_VISION_MODE: "mock" })).toThrow(
      EnvValidationError,
    );
  });

  it("requires explicit live opt-in, API key, FX rate, and bounded budget <= RM30 for live mode", () => {
    const syntheticKey = "paperforge-synthetic-live-key-01";
    const validLive = parseEnv({
      NODE_ENV: "development",
      PAPERFORGE_VISION_MODE: "live",
      PAPERFORGE_GEMINI_LIVE_ENABLED: "true",
      GEMINI_API_KEY: syntheticKey,
      PAPERFORGE_VISION_USD_TO_MYR: "4.20",
      PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: String(
        APPROVED_MONTHLY_APPLICATION_CAP_MICROMYR,
      ),
    });
    const resolved = resolveVisionRuntimeConfig(validLive);
    expect(resolved.mode).toBe("live");
    expect(resolved.geminiLiveEnabled).toBe(true);
    expect(resolved.usdToMyrRate).toBe(4.2);
    expect(resolved.availableBudgetMicroMyr).toBe(30_000_000);
    expect(JSON.stringify(resolved.safeSnapshot)).not.toContain(syntheticKey);

    // Missing live flag
    expect(() =>
      parseEnv({
        PAPERFORGE_VISION_MODE: "live",
        GEMINI_API_KEY: syntheticKey,
        PAPERFORGE_VISION_USD_TO_MYR: "4.20",
        PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "10000000",
      }),
    ).toThrow(EnvValidationError);

    // Live flag without live mode
    expect(() =>
      parseEnv({
        PAPERFORGE_VISION_MODE: "native-only",
        PAPERFORGE_GEMINI_LIVE_ENABLED: "true",
      }),
    ).toThrow(EnvValidationError);

    // Missing API key
    expect(() =>
      parseEnv({
        PAPERFORGE_VISION_MODE: "live",
        PAPERFORGE_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_VISION_USD_TO_MYR: "4.20",
        PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "10000000",
      }),
    ).toThrow(EnvValidationError);

    // Missing FX rate
    expect(() =>
      parseEnv({
        PAPERFORGE_VISION_MODE: "live",
        PAPERFORGE_GEMINI_LIVE_ENABLED: "true",
        GEMINI_API_KEY: syntheticKey,
        PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "10000000",
      }),
    ).toThrow(EnvValidationError);

    // Budget above RM30 monthly cap
    expect(() =>
      parseEnv({
        PAPERFORGE_VISION_MODE: "live",
        PAPERFORGE_GEMINI_LIVE_ENABLED: "true",
        GEMINI_API_KEY: syntheticKey,
        PAPERFORGE_VISION_USD_TO_MYR: "4.20",
        PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "30000001",
      }),
    ).toThrow(EnvValidationError);

    // Invalid API key whitespace must not leak key value in EnvValidationError
    const secretCanary = "paperforge-synthetic-whitespace-canary-01";
    let caught: unknown;
    try {
      parseEnv({ GEMINI_API_KEY: ` ${secretCanary} ` });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EnvValidationError);
    expect((caught as Error).message).not.toContain(secretCanary);
  });

  it("sanitizes secret tokens across key, query-string, and header patterns", () => {
    const secret = "custom-synthetic-token-998877";
    // Construct synthetic provider-shaped pattern at runtime to test regex redaction without committing key-like literals.
    const runtimeGoogleShapedCanary = ["AI", "za", "SyntheticPatternCanary1234567890"].join("");
    const raw =
      `failed https://generativelanguage.googleapis.com/v1beta?key=${secret} ` +
      `x-goog-api-key: ${secret} ${runtimeGoogleShapedCanary}`;
    const scrubbed = sanitizeVisionSecrets(raw, secret);

    expect(scrubbed).not.toContain(secret);
    expect(scrubbed).not.toContain(runtimeGoogleShapedCanary);
    expect(scrubbed).toContain("[REDACTED_API_KEY]");
    expect(isSensitiveCredentialEnvKey("GEMINI_API_KEY")).toBe(true);
    expect(isSensitiveCredentialEnvKey("GOOGLE_API_KEY")).toBe(true);
    expect(isSensitiveCredentialEnvKey("GOOGLE_GEMINI_BASE_URL")).toBe(true);
    expect(isSensitiveCredentialEnvKey("PAPERFORGE_VISION_USD_TO_MYR")).toBe(true);
    expect(isSensitiveCredentialEnvKey("PATH")).toBe(false);
  });

  it("strips Gemini and vision credentials from spawned native PDF watchdog and extraction children", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "paperforge-child-env-"));
    tempDirs.push(dir);
    const reportPath = path.join(dir, "observed-child-env.json");
    const inspectorScript = path.join(dir, "inspect-env-worker.mjs");
    writeFileSync(
      inspectorScript,
      `
        import { writeFileSync } from "node:fs";
        const jobId = process.env.PAPERFORGE_PDF_WORKER_JOB_ID;
        writeFileSync(
          ${JSON.stringify(reportPath)},
          JSON.stringify({
            GEMINI_API_KEY: process.env.GEMINI_API_KEY ?? null,
            GOOGLE_API_KEY: process.env.GOOGLE_API_KEY ?? null,
            GOOGLE_GEMINI_BASE_URL: process.env.GOOGLE_GEMINI_BASE_URL ?? null,
            PAPERFORGE_VISION_MODE: process.env.PAPERFORGE_VISION_MODE ?? null,
          }),
        );
        process.on("message", (msg) => {
          if (msg?.type === "start") {
            process.send(
              { type: "error", jobId, code: "INVALID_INPUT", message: "env-inspection-complete", retryable: false },
              () => process.exit(0),
            );
          }
        });
        process.send({ type: "ready", jobId });
      `,
      "utf8",
    );

    const prevGemini = process.env.GEMINI_API_KEY;
    const prevGoogle = process.env.GOOGLE_API_KEY;
    const prevBaseUrl = process.env.GOOGLE_GEMINI_BASE_URL;
    const prevMode = process.env.PAPERFORGE_VISION_MODE;
    process.env.GEMINI_API_KEY = "paperforge-synthetic-parent-gemini-key";
    process.env.GOOGLE_API_KEY = "paperforge-synthetic-parent-google-key";
    process.env.GOOGLE_GEMINI_BASE_URL = "https://example.invalid";
    process.env.PAPERFORGE_VISION_MODE = "live";

    try {
      const extractor = createNativePdfDocumentExtractor({
        workerCommand: { command: process.execPath, args: [inspectorScript] },
      });
      const samplePdf = buildSyntheticPdf([
        { operations: [pdfTextOp("Child env isolation check", 72, 720, 12)] },
      ]);
      await expect(
        extractor.extract({ fileName: "env-check.pdf", format: "pdf", content: samplePdf }),
      ).rejects.toThrow("env-inspection-complete");

      const observed = JSON.parse(readFileSync(reportPath, "utf8")) as Record<
        string,
        string | null
      >;
      expect(observed).toEqual({
        GEMINI_API_KEY: null,
        GOOGLE_API_KEY: null,
        GOOGLE_GEMINI_BASE_URL: null,
        PAPERFORGE_VISION_MODE: null,
      });
    } finally {
      if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemini;
      if (prevGoogle === undefined) delete process.env.GOOGLE_API_KEY;
      else process.env.GOOGLE_API_KEY = prevGoogle;
      if (prevBaseUrl === undefined) delete process.env.GOOGLE_GEMINI_BASE_URL;
      else process.env.GOOGLE_GEMINI_BASE_URL = prevBaseUrl;
      if (prevMode === undefined) delete process.env.PAPERFORGE_VISION_MODE;
      else process.env.PAPERFORGE_VISION_MODE = prevMode;
    }
  }, 15_000);
});

describe("Server-side educational examination configuration (PF-05.4-B)", () => {
  it("defaults safely to mock across all environments and keeps vision live authorization strictly separate", () => {
    const parsedDefault = parseEnv({
      NODE_ENV: "production",
      AI_PROVIDER: "",
      PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "",
      PAPERFORGE_EXAM_GEMINI_MODEL: "",
      PAPERFORGE_AI_USD_TO_MYR: "",
      PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "",
      PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "",
    });
    expect(resolveEducationalExamRuntimeConfig(parsedDefault)).toEqual({
      provider: "mock",
      geminiLiveEnabled: false,
      modelId: "gemini-4-hydrogen",
      runCapMicroMyr: APPROVED_EXAM_RUN_CAP_MICROMYR,
      safeSnapshot: {
        provider: "mock",
        geminiLiveEnabled: false,
        modelId: "gemini-4-hydrogen",
        geminiApiKeyPresent: false,
        runCapMicroMyr: APPROVED_EXAM_RUN_CAP_MICROMYR,
      },
    });

    // Live vision credentials and authorization NEVER authorize live educational dispatch.
    const visionOnlyKey = "paperforge-synthetic-vision-live-key-01";
    const parsedVisionLive = parseEnv({
      PAPERFORGE_VISION_MODE: "live",
      PAPERFORGE_GEMINI_LIVE_ENABLED: "true",
      GEMINI_API_KEY: visionOnlyKey,
      PAPERFORGE_VISION_USD_TO_MYR: "4.50",
      PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "25000000",
    });
    const eduFromVisionEnv = resolveEducationalExamRuntimeConfig(parsedVisionLive);
    expect(eduFromVisionEnv.provider).toBe("mock");
    expect(eduFromVisionEnv.geminiLiveEnabled).toBe(false);
    expect(eduFromVisionEnv.safeSnapshot.geminiApiKeyPresent).toBe(true);
    expect(JSON.stringify(eduFromVisionEnv.safeSnapshot)).not.toContain(visionOnlyKey);
  });

  it("validates explicit Hydrogen educational live configuration and rejects incomplete, conflicting, or over-cap settings", () => {
    const syntheticKey = "paperforge-synthetic-exam-live-key-01";
    const valid = parseEnv({
      NODE_ENV: "development",
      AI_PROVIDER: "gemini",
      PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
      PAPERFORGE_EXAM_GEMINI_MODEL: "gemini-4-hydrogen",
      GEMINI_API_KEY: syntheticKey,
      PAPERFORGE_AI_USD_TO_MYR: "4.50",
      PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
      PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "8000000",
    });
    const resolved = resolveEducationalExamRuntimeConfig(valid);
    expect(resolved).toMatchObject({
      provider: "gemini",
      geminiLiveEnabled: true,
      modelId: "gemini-4-hydrogen",
      usdToMyrRate: 4.5,
      availableBudgetMicroMyr: 25_000_000,
      runCapMicroMyr: 8_000_000,
    });
    expect(JSON.stringify(resolved.safeSnapshot)).not.toContain(syntheticKey);

    // Matching vision + educational FX & monthly ceiling is allowed while keeping flags independent.
    expect(() =>
      parseEnv({
        PAPERFORGE_VISION_MODE: "live",
        PAPERFORGE_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_VISION_USD_TO_MYR: "4.50",
        PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "25000000",
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        GEMINI_API_KEY: syntheticKey,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
      }),
    ).not.toThrow();

    // Missing explicit live opt-in
    expect(() =>
      parseEnv({
        AI_PROVIDER: "gemini",
        GEMINI_API_KEY: syntheticKey,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
      }),
    ).toThrow(EnvValidationError);

    // Live opt-in without AI_PROVIDER=gemini
    expect(() =>
      parseEnv({
        AI_PROVIDER: "mock",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
      }),
    ).toThrow(EnvValidationError);

    // Missing GEMINI_API_KEY
    expect(() =>
      parseEnv({
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
      }),
    ).toThrow(EnvValidationError);

    // Missing FX rate
    expect(() =>
      parseEnv({
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        GEMINI_API_KEY: syntheticKey,
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
      }),
    ).toThrow(EnvValidationError);

    // Missing available monthly budget
    expect(() =>
      parseEnv({
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        GEMINI_API_KEY: syntheticKey,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
      }),
    ).toThrow(EnvValidationError);

    // Unpriced / unsupported live model
    expect(() =>
      parseEnv({
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_EXAM_GEMINI_MODEL: "gemini-3.5-flash-lite",
        GEMINI_API_KEY: syntheticKey,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
      }),
    ).toThrow(EnvValidationError);

    // Monthly budget above RM30 cap
    expect(() =>
      parseEnv({
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        GEMINI_API_KEY: syntheticKey,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "30000001",
      }),
    ).toThrow(EnvValidationError);

    // Run cap above RM8 pilot allowance
    expect(() =>
      parseEnv({
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        GEMINI_API_KEY: syntheticKey,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
        PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "8000001",
      }),
    ).toThrow(EnvValidationError);

    // Run cap exceeding monthly available budget
    expect(() =>
      parseEnv({
        AI_PROVIDER: "gemini",
        PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
        GEMINI_API_KEY: syntheticKey,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "5000000",
        PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "6000000",
      }),
    ).toThrow(EnvValidationError);

    // Inconsistent vision vs AI monthly ceilings within one process
    expect(() =>
      parseEnv({
        PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "15000000",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
      }),
    ).toThrow(EnvValidationError);

    // Inconsistent vision vs AI FX rates within one process
    expect(() =>
      parseEnv({
        PAPERFORGE_VISION_USD_TO_MYR: "4.20",
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
      }),
    ).toThrow(EnvValidationError);

    // Educational AI env keys are stripped from spawned child workers.
    expect(isSensitiveCredentialEnvKey("AI_PROVIDER")).toBe(true);
    expect(isSensitiveCredentialEnvKey("PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED")).toBe(true);
    expect(isSensitiveCredentialEnvKey("PAPERFORGE_EXAM_AUTHORIZATION_FILE")).toBe(true);
    expect(isSensitiveCredentialEnvKey("PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED")).toBe(true);
    expect(isSensitiveCredentialEnvKey("PAPERFORGE_BLUEPRINT_GEMINI_MODEL")).toBe(true);
    expect(isSensitiveCredentialEnvKey("PAPERFORGE_BLUEPRINT_RUN_CAP_MICROMYR")).toBe(true);
    expect(isSensitiveCredentialEnvKey("PAPERFORGE_AI_USD_TO_MYR")).toBe(true);
    expect(isSensitiveCredentialEnvKey("PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR")).toBe(true);

    // Optional server-local exam authorization file path validates and rejects padded/control chars.
    expect(
      parseEnv({ PAPERFORGE_EXAM_AUTHORIZATION_FILE: ".data/exam-authorizations.json" })
        .PAPERFORGE_EXAM_AUTHORIZATION_FILE,
    ).toBe(".data/exam-authorizations.json");
    expect(
      parseEnv({ PAPERFORGE_EXAM_AUTHORIZATION_FILE: "" }).PAPERFORGE_EXAM_AUTHORIZATION_FILE,
    ).toBeUndefined();
    expect(() =>
      parseEnv({ PAPERFORGE_EXAM_AUTHORIZATION_FILE: " .data/exam-authorizations.json " }),
    ).toThrow(EnvValidationError);
    expect(() =>
      parseEnv({ PAPERFORGE_EXAM_AUTHORIZATION_FILE: ".data/exam\u0000auth.json" }),
    ).toThrow(EnvValidationError);
  });

  it("isolates live blueprint extraction enablement from vision and exam-generation settings and defaults to offline (PF-06.2B)", () => {
    const syntheticKey = "AIzaSySyntheticBlueprintTestKey0000000001";

    // Default environment keeps blueprint extraction strictly offline.
    const defaultBlueprint = resolveBlueprintExtractionRuntimeConfig(parseEnv({}));
    expect(defaultBlueprint.mode).toBe("offline");
    expect(defaultBlueprint.geminiLiveEnabled).toBe(false);
    expect(defaultBlueprint.modelId).toBe("gemini-4-hydrogen");
    expect(defaultBlueprint.runCapMicroMyr).toBe(APPROVED_EXAM_RUN_CAP_MICROMYR);
    expect(defaultBlueprint.safeSnapshot.geminiApiKeyPresent).toBe(false);

    // Enabling BOTH vision live AND exam-generation live does NOT enable blueprint extraction live.
    const visionAndExamLive = parseEnv({
      PAPERFORGE_VISION_MODE: "live",
      PAPERFORGE_GEMINI_LIVE_ENABLED: "true",
      PAPERFORGE_VISION_USD_TO_MYR: "4.50",
      PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "25000000",
      AI_PROVIDER: "gemini",
      PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: "true",
      GEMINI_API_KEY: syntheticKey,
      PAPERFORGE_AI_USD_TO_MYR: "4.50",
      PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
    });
    expect(resolveBlueprintExtractionRuntimeConfig(visionAndExamLive).mode).toBe("offline");
    expect(resolveBlueprintExtractionRuntimeConfig(visionAndExamLive).geminiLiveEnabled).toBe(
      false,
    );

    // Enabling blueprint extraction live does NOT enable vision live or exam-generation live.
    const blueprintOnlyEnv = parseEnv({
      PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED: "true",
      PAPERFORGE_BLUEPRINT_GEMINI_MODEL: "gemini-4-hydrogen",
      PAPERFORGE_BLUEPRINT_RUN_CAP_MICROMYR: "8000000",
      GEMINI_API_KEY: syntheticKey,
      PAPERFORGE_AI_USD_TO_MYR: "4.50",
      PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
    });
    const blueprintResolved = resolveBlueprintExtractionRuntimeConfig(blueprintOnlyEnv);
    expect(blueprintResolved.mode).toBe("live-gemini");
    expect(blueprintResolved.geminiLiveEnabled).toBe(true);
    expect(blueprintResolved.modelId).toBe("gemini-4-hydrogen");
    expect(blueprintResolved.safeSnapshot.geminiApiKeyPresent).toBe(true);
    expect(JSON.stringify(blueprintResolved.safeSnapshot)).not.toContain(syntheticKey);
    expect(resolveVisionRuntimeConfig(blueprintOnlyEnv).geminiLiveEnabled).toBe(false);
    expect(resolveEducationalExamRuntimeConfig(blueprintOnlyEnv).provider).toBe("mock");
    expect(resolveEducationalExamRuntimeConfig(blueprintOnlyEnv).geminiLiveEnabled).toBe(false);

    // Missing required credentials/FX/budget or invalid model/cap fails env validation.
    expect(() =>
      parseEnv({
        PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
      }),
    ).toThrow(EnvValidationError);
    expect(() =>
      parseEnv({
        PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED: "true",
        GEMINI_API_KEY: syntheticKey,
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
      }),
    ).toThrow(EnvValidationError);
    expect(() =>
      parseEnv({
        PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED: "true",
        GEMINI_API_KEY: syntheticKey,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
      }),
    ).toThrow(EnvValidationError);
    expect(() =>
      parseEnv({
        PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_BLUEPRINT_GEMINI_MODEL: "gemini-3.5-flash-lite",
        GEMINI_API_KEY: syntheticKey,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
      }),
    ).toThrow(EnvValidationError);
    expect(() =>
      parseEnv({
        PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED: "true",
        PAPERFORGE_BLUEPRINT_RUN_CAP_MICROMYR: "6000000",
        GEMINI_API_KEY: syntheticKey,
        PAPERFORGE_AI_USD_TO_MYR: "4.50",
        PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "5000000",
      }),
    ).toThrow(EnvValidationError);
  });
});
