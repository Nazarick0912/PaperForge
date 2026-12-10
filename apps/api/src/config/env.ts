import { fileURLToPath } from "node:url";
import { z } from "zod";
import { DataDirectorySchema } from "./data-directory.js";

const LOOPBACK_HOST = "127.0.0.1";
const DEFAULT_PORT = 3000;

export const VISION_MODES = ["native-only", "mock", "live"] as const;
export type VisionMode = (typeof VISION_MODES)[number];

/** Approved project monthly application expenditure cap: RM30 = 30,000,000 micro-MYR. */
export const APPROVED_MONTHLY_APPLICATION_CAP_MICROMYR = 30_000_000;

const emptyToUndefined = (value: unknown): unknown => (value === "" ? undefined : value);

const strictBooleanStringSchema = z.preprocess(
  emptyToUndefined,
  z
    .enum(["true", "false"], {
      error: 'Must be "true" or "false"',
    })
    .transform((value) => value === "true")
    .optional(),
);

const optionalApiKeySchema = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .refine((value) => value.trim().length > 0 && value.trim() === value, {
      message: "Must be a non-empty value without leading or trailing whitespace",
    })
    .refine((value) => !/[\r\n]/.test(value), {
      message: "Must not contain newline characters",
    })
    .optional(),
);

const optionalUsdToMyrSchema = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .regex(/^\d+(?:\.\d{1,6})?$/, "Must be a positive decimal number with up to 6 decimal places")
    .transform((value) => Number(value))
    .pipe(
      z
        .number()
        .finite()
        .min(0.01, "Must be at least 0.01 MYR/USD")
        .max(1000, "Must be at most 1000 MYR/USD"),
    )
    .optional(),
);

const optionalBudgetMicroMyrSchema = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .regex(/^[1-9]\d*$/, "Must be a positive integer micro-MYR amount")
    .transform((value) => Number.parseInt(value, 10))
    .pipe(
      z
        .number()
        .int()
        .min(1)
        .max(
          APPROVED_MONTHLY_APPLICATION_CAP_MICROMYR,
          `Must not exceed the approved RM30 monthly application cap (${APPROVED_MONTHLY_APPLICATION_CAP_MICROMYR} micro-MYR)`,
        ),
    )
    .optional(),
);

const portSchema = z
  .string()
  .regex(/^[1-9]\d*$/, "PORT must be an integer between 1 and 65535")
  .transform((value) => Number.parseInt(value, 10))
  .pipe(z.number().int().min(1).max(65535))
  .default(DEFAULT_PORT);

const envSchema = z
  .object({
    HOST: z
      .literal(LOOPBACK_HOST, {
        error: `HOST must be ${LOOPBACK_HOST} during this local-only prototype`,
      })
      .default(LOOPBACK_HOST),
    PORT: portSchema,
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATA_DIR: DataDirectorySchema.optional(),
    PAPERFORGE_VISION_MODE: z.preprocess(emptyToUndefined, z.enum(VISION_MODES).optional()),
    PAPERFORGE_GEMINI_LIVE_ENABLED: strictBooleanStringSchema,
    GEMINI_API_KEY: optionalApiKeySchema,
    PAPERFORGE_VISION_USD_TO_MYR: optionalUsdToMyrSchema,
    PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: optionalBudgetMicroMyrSchema,
  })
  .superRefine((env, ctx) => {
    const mode: VisionMode = env.PAPERFORGE_VISION_MODE ?? "native-only";
    const liveEnabled = env.PAPERFORGE_GEMINI_LIVE_ENABLED ?? false;

    if (mode === "mock" && env.NODE_ENV === "production") {
      ctx.addIssue({
        code: "custom",
        path: ["PAPERFORGE_VISION_MODE"],
        message: 'PAPERFORGE_VISION_MODE="mock" is not permitted when NODE_ENV="production"',
      });
    }

    if (liveEnabled && mode !== "live") {
      ctx.addIssue({
        code: "custom",
        path: ["PAPERFORGE_GEMINI_LIVE_ENABLED"],
        message: 'PAPERFORGE_GEMINI_LIVE_ENABLED=true requires PAPERFORGE_VISION_MODE="live"',
      });
    }

    if (mode === "live") {
      if (!liveEnabled) {
        ctx.addIssue({
          code: "custom",
          path: ["PAPERFORGE_GEMINI_LIVE_ENABLED"],
          message: 'PAPERFORGE_VISION_MODE="live" requires PAPERFORGE_GEMINI_LIVE_ENABLED=true',
        });
      }
      if (!env.GEMINI_API_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["GEMINI_API_KEY"],
          message: 'GEMINI_API_KEY is required when PAPERFORGE_VISION_MODE="live"',
        });
      }
      if (env.PAPERFORGE_VISION_USD_TO_MYR === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["PAPERFORGE_VISION_USD_TO_MYR"],
          message: 'PAPERFORGE_VISION_USD_TO_MYR is required when PAPERFORGE_VISION_MODE="live"',
        });
      }
      if (env.PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR"],
          message:
            'PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR is required when PAPERFORGE_VISION_MODE="live"',
        });
      }
    }
  });

export type AppEnv = z.infer<typeof envSchema>;
export type NodeEnv = AppEnv["NODE_ENV"];

export interface SafeVisionConfigSnapshot {
  readonly mode: VisionMode;
  readonly geminiLiveEnabled: boolean;
  readonly geminiApiKeyPresent: boolean;
  readonly usdToMyrRate?: number;
  readonly availableBudgetMicroMyr?: number;
}

export interface ResolvedVisionRuntimeConfig {
  readonly mode: VisionMode;
  readonly geminiLiveEnabled: boolean;
  /** Server-side secret only; never log, serialize, or expose to clients/children. */
  readonly geminiApiKey?: string;
  readonly usdToMyrRate?: number;
  readonly availableBudgetMicroMyr?: number;
  readonly safeSnapshot: SafeVisionConfigSnapshot;
}

export function resolveVisionRuntimeConfig(env: AppEnv): ResolvedVisionRuntimeConfig {
  const mode: VisionMode = env.PAPERFORGE_VISION_MODE ?? "native-only";
  const geminiLiveEnabled = env.PAPERFORGE_GEMINI_LIVE_ENABLED ?? false;
  const safeSnapshot: SafeVisionConfigSnapshot = {
    mode,
    geminiLiveEnabled,
    geminiApiKeyPresent: Boolean(env.GEMINI_API_KEY),
    ...(env.PAPERFORGE_VISION_USD_TO_MYR !== undefined
      ? { usdToMyrRate: env.PAPERFORGE_VISION_USD_TO_MYR }
      : {}),
    ...(env.PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR !== undefined
      ? { availableBudgetMicroMyr: env.PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR }
      : {}),
  };

  return {
    mode,
    geminiLiveEnabled,
    ...(env.GEMINI_API_KEY !== undefined ? { geminiApiKey: env.GEMINI_API_KEY } : {}),
    ...(env.PAPERFORGE_VISION_USD_TO_MYR !== undefined
      ? { usdToMyrRate: env.PAPERFORGE_VISION_USD_TO_MYR }
      : {}),
    ...(env.PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR !== undefined
      ? { availableBudgetMicroMyr: env.PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR }
      : {}),
    safeSnapshot,
  };
}

/**
 * Scrubs any configured API key or Google API key / header pattern from logs,
 * error messages, and diagnostic strings.
 */
export function sanitizeVisionSecrets(text: string, apiKey?: string | null): string {
  let out = text;
  const trimmedKey = apiKey?.trim();
  if (trimmedKey && trimmedKey.length > 0) {
    out = out.split(trimmedKey).join("[REDACTED_API_KEY]");
  }
  out = out.replace(/AIza[0-9A-Za-z_-]{16,}/g, "[REDACTED_API_KEY]");
  out = out.replace(/([?&]key=)([^&\s"'`]+)/gi, "$1[REDACTED_API_KEY]");
  out = out.replace(/(x-goog-api-key\s*[:=]\s*)([^\s,"'}\]]+)/gi, "$1[REDACTED_API_KEY]");
  return out;
}

const SENSITIVE_CHILD_ENV_EXACT = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
]);

const SENSITIVE_CHILD_ENV_PREFIXES = [
  "GOOGLE_GENAI_",
  "GOOGLE_GEMINI_",
  "GOOGLE_VERTEX_",
  "GOOGLE_CLOUD_",
  "PAPERFORGE_GEMINI_",
  "PAPERFORGE_VISION_",
] as const;

export function isSensitiveCredentialEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  if (SENSITIVE_CHILD_ENV_EXACT.has(upper)) {
    return true;
  }
  return SENSITIVE_CHILD_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

export class EnvValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid environment configuration: ${issues.join("; ")}`);
    this.name = "EnvValidationError";
    this.issues = issues;
  }
}

export function resolveApiEnvFilePath(): string {
  return fileURLToPath(new URL("../../.env", import.meta.url));
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

export function loadApiEnvFile(envFilePath: string = resolveApiEnvFilePath()): boolean {
  try {
    process.loadEnvFile(envFilePath);
    return true;
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

export function parseEnv(rawEnv: Record<string, string | undefined>): AppEnv {
  const result = envSchema.safeParse(rawEnv);

  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const field = issue.path.length > 0 ? issue.path.join(".") : "environment";
      return `${field}: ${sanitizeVisionSecrets(issue.message, rawEnv.GEMINI_API_KEY)}`;
    });
    throw new EnvValidationError(issues);
  }

  return result.data;
}
