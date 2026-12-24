import { EmailAddressSchema, NewPasswordSchema } from "@paperforge/shared";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { DataDirectorySchema } from "./data-directory.js";

const LOOPBACK_HOST = "127.0.0.1";
const DEFAULT_PORT = 3000;
export const DEV_ACCOUNT_DEFAULTS = {
  PAPERFORGE_ADMIN_EMAIL: "admin@paperforge.local",
  PAPERFORGE_ADMIN_PASSWORD: "AdminPass123!",
  PAPERFORGE_DEV_EDUCATOR_EMAIL: "educator@paperforge.local",
  PAPERFORGE_DEV_EDUCATOR_PASSWORD: "Educator123!",
} as const;

export const VISION_MODES = ["native-only", "mock", "live", "openai-compatible"] as const;
export type VisionMode = (typeof VISION_MODES)[number];

export const DEFAULT_EVIDENCE_CHARACTERS = 60_000;
export const AI_PROVIDERS = ["mock", "gemini", "openai-compatible"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

/** Pinned live educational examination models currently in the verified priced registry. */
export const SUPPORTED_LIVE_EXAM_GEMINI_MODELS = ["gemini-4-hydrogen"] as const;
export type SupportedLiveExamGeminiModel = (typeof SUPPORTED_LIVE_EXAM_GEMINI_MODELS)[number];

/**
 * Hard application-wide total monthly expenditure ceiling: RM30 = 30,000,000 micro-MYR.
 *
 * `PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR` and `PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR`
 * configure the operator's **total authorized funded monthly ceiling** (`1..30,000,000` micro-MYR)
 * for the current UTC month — NOT incremental remaining headroom. Remaining local ledger headroom
 * is computed as `min(configured ceiling, persisted monthly policy) - existing UTC-month commitments`.
 */
export const APPROVED_MONTHLY_APPLICATION_CAP_MICROMYR = 30_000_000;

/** Provisional single-request educational examination pilot run cap: RM8 = 8,000,000 micro-MYR. */
export const APPROVED_EXAM_RUN_CAP_MICROMYR = 8_000_000;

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

const optionalExamRunCapMicroMyrSchema = z.preprocess(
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
          APPROVED_EXAM_RUN_CAP_MICROMYR,
          `Must not exceed the approved RM8 educational run cap (${APPROVED_EXAM_RUN_CAP_MICROMYR} micro-MYR)`,
        ),
    )
    .optional(),
);

const optionalOperatorFilePathSchema = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .refine((value) => value.trim().length > 0 && value.trim() === value, {
      message: "Must be a non-empty file path without leading or trailing whitespace",
    })
    .refine((value) => !/[\r\n\0]/.test(value), {
      message: "Must not contain control characters",
    })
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
    PAPERFORGE_ADMIN_EMAIL: z.preprocess(emptyToUndefined, EmailAddressSchema.optional()),
    PAPERFORGE_ADMIN_PASSWORD: z.preprocess(emptyToUndefined, NewPasswordSchema.optional()),
    PAPERFORGE_DEV_EDUCATOR_EMAIL: z.preprocess(emptyToUndefined, EmailAddressSchema.optional()),
    PAPERFORGE_DEV_EDUCATOR_PASSWORD: z.preprocess(emptyToUndefined, NewPasswordSchema.optional()),
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATA_DIR: DataDirectorySchema.optional(),
    PAPERFORGE_VISION_MODE: z.preprocess(emptyToUndefined, z.enum(VISION_MODES).optional()),
    PAPERFORGE_GEMINI_LIVE_ENABLED: strictBooleanStringSchema,
    GEMINI_API_KEY: optionalApiKeySchema,
    PAPERFORGE_VISION_USD_TO_MYR: optionalUsdToMyrSchema,
    PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: optionalBudgetMicroMyrSchema,
    AI_BASE_URL: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .transform((raw, ctx) => {
          if (
            /^https?:\/\/[^/]/i.test(raw) &&
            !/[\s?#\\]/.test(raw) &&
            !raw.split("/")[2]?.includes("@") &&
            URL.canParse(raw)
          ) {
            const url = new URL(raw);
            if (!url.username && !url.password) return url.href.replace(/\/+$/, "");
          }
          ctx.addIssue({
            code: "custom",
            message: "Expected an HTTP(S) base URL without credentials, query or fragment",
          });
          return z.NEVER;
        })
        .optional(),
    ),
    AI_MODEL: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .refine((value) => !/\p{Cc}/u.test(value), "Control characters are not allowed")
        .transform((value) => value.trim())
        .pipe(z.string().min(1).max(128))
        .optional(),
    ),
    AI_API_KEY: optionalApiKeySchema.refine(
      (value) => !value || /^[\x20-\x7e]+$/.test(value),
      "Expected a header-safe API key",
    ),
    PAPERFORGE_VISION_CONCURRENCY: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .regex(/^[1-8]$/, "Expected a concurrency of 1 through 8")
        .transform(Number)
        .optional(),
    ),
    AI_EVIDENCE_CHARACTERS: z.preprocess(
      emptyToUndefined,
      z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1_500).max(200_000)).optional(),
    ),
    AI_TIMEOUT_MS: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .regex(/^\d+$/)
        .transform(Number)
        .pipe(z.number().int().min(1000).max(300000))
        .optional(),
    ),
    AI_PROVIDER: z.preprocess(emptyToUndefined, z.enum(AI_PROVIDERS).optional()),
    PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: strictBooleanStringSchema,
    PAPERFORGE_SLIDES_GEMINI_LIVE_ENABLED: strictBooleanStringSchema,
    PAPERFORGE_SLIDES_GEMINI_FREE_TIER_ENABLED: strictBooleanStringSchema,
    PAPERFORGE_EXAM_GEMINI_MODEL: z.preprocess(
      emptyToUndefined,
      z.enum(SUPPORTED_LIVE_EXAM_GEMINI_MODELS).optional(),
    ),
    PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED: strictBooleanStringSchema,
    PAPERFORGE_BLUEPRINT_GEMINI_MODEL: z.preprocess(
      emptyToUndefined,
      z.enum(SUPPORTED_LIVE_EXAM_GEMINI_MODELS).optional(),
    ),
    PAPERFORGE_BLUEPRINT_RUN_CAP_MICROMYR: optionalExamRunCapMicroMyrSchema,
    PAPERFORGE_BLUEPRINT_AUTHORIZATION_FILE: optionalOperatorFilePathSchema,
    PAPERFORGE_EXAM_AUTHORIZATION_FILE: optionalOperatorFilePathSchema,
    PAPERFORGE_AI_USD_TO_MYR: optionalUsdToMyrSchema,
    PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: optionalBudgetMicroMyrSchema,
    PAPERFORGE_EXAM_RUN_CAP_MICROMYR: optionalExamRunCapMicroMyrSchema,
  })
  .superRefine((env, ctx) => {
    const mode: VisionMode = env.PAPERFORGE_VISION_MODE ?? "native-only";
    const liveEnabled = env.PAPERFORGE_GEMINI_LIVE_ENABLED ?? false;
    const aiProvider: AiProvider = env.AI_PROVIDER ?? "mock";
    const examLiveEnabled = env.PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED ?? false;
    const blueprintLiveEnabled = env.PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED ?? false;

    if (aiProvider === "openai-compatible" || mode === "openai-compatible") {
      for (const key of ["AI_BASE_URL", "AI_MODEL"] as const) {
        if (!env[key])
          ctx.addIssue({ code: "custom", path: [key], message: "Required for openai-compatible" });
      }
      env.AI_TIMEOUT_MS ??= 120000;
    }
    if (aiProvider === "openai-compatible" && blueprintLiveEnabled)
      ctx.addIssue({
        code: "custom",
        path: ["PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED"],
        message: "Choose only one live blueprint provider",
      });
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

    if (
      env.PAPERFORGE_AI_USD_TO_MYR !== undefined &&
      env.PAPERFORGE_VISION_USD_TO_MYR !== undefined &&
      env.PAPERFORGE_AI_USD_TO_MYR !== env.PAPERFORGE_VISION_USD_TO_MYR
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["PAPERFORGE_AI_USD_TO_MYR"],
        message:
          "PAPERFORGE_AI_USD_TO_MYR must match PAPERFORGE_VISION_USD_TO_MYR when both are configured",
      });
    }

    if (
      env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR !== undefined &&
      env.PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR !== undefined &&
      env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR !==
        env.PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR"],
        message:
          "PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR must match PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR when both are configured",
      });
    }

    if (examLiveEnabled && aiProvider !== "gemini") {
      ctx.addIssue({
        code: "custom",
        path: ["PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED"],
        message: 'PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED=true requires AI_PROVIDER="gemini"',
      });
    }

    if (aiProvider === "gemini") {
      if (!examLiveEnabled) {
        ctx.addIssue({
          code: "custom",
          path: ["PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED"],
          message: 'AI_PROVIDER="gemini" requires PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED=true',
        });
      }
      if (!env.GEMINI_API_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["GEMINI_API_KEY"],
          message: 'GEMINI_API_KEY is required when AI_PROVIDER="gemini"',
        });
      }
      if (env.PAPERFORGE_AI_USD_TO_MYR === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["PAPERFORGE_AI_USD_TO_MYR"],
          message: 'PAPERFORGE_AI_USD_TO_MYR is required when AI_PROVIDER="gemini"',
        });
      }
      if (env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR"],
          message: 'PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR is required when AI_PROVIDER="gemini"',
        });
      }
    }

    if (blueprintLiveEnabled) {
      if (!env.GEMINI_API_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["GEMINI_API_KEY"],
          message: "GEMINI_API_KEY is required when PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED=true",
        });
      }
      if (env.PAPERFORGE_AI_USD_TO_MYR === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["PAPERFORGE_AI_USD_TO_MYR"],
          message:
            "PAPERFORGE_AI_USD_TO_MYR is required when PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED=true",
        });
      }
      if (env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR"],
          message:
            "PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR is required when PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED=true",
        });
      }
    }

    if (env.PAPERFORGE_SLIDES_GEMINI_FREE_TIER_ENABLED) {
      if (!env.GEMINI_API_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["GEMINI_API_KEY"],
          message:
            "A billing-disabled Gemini Free Tier project key is required for free-tier slides",
        });
      }
      if (env.PAPERFORGE_SLIDES_GEMINI_LIVE_ENABLED) {
        ctx.addIssue({
          code: "custom",
          path: ["PAPERFORGE_SLIDES_GEMINI_FREE_TIER_ENABLED"],
          message: "Select only one Gemini mode for Lecture Summary",
        });
      }
    }

    if (env.PAPERFORGE_SLIDES_GEMINI_LIVE_ENABLED) {
      for (const key of [
        "GEMINI_API_KEY",
        "PAPERFORGE_AI_USD_TO_MYR",
        "PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR",
      ] as const) {
        if (env[key] === undefined) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `${key} is required for live Gemini slide generation`,
          });
        }
      }
    }
    const effectiveRunCap = env.PAPERFORGE_EXAM_RUN_CAP_MICROMYR;
    if (
      effectiveRunCap !== undefined &&
      env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR !== undefined &&
      effectiveRunCap > env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["PAPERFORGE_EXAM_RUN_CAP_MICROMYR"],
        message:
          "PAPERFORGE_EXAM_RUN_CAP_MICROMYR must not exceed PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR",
      });
    }

    const effectiveBlueprintRunCap = env.PAPERFORGE_BLUEPRINT_RUN_CAP_MICROMYR;
    if (
      effectiveBlueprintRunCap !== undefined &&
      env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR !== undefined &&
      effectiveBlueprintRunCap > env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["PAPERFORGE_BLUEPRINT_RUN_CAP_MICROMYR"],
        message:
          "PAPERFORGE_BLUEPRINT_RUN_CAP_MICROMYR must not exceed PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR",
      });
    }
  });

export type AppEnv = z.infer<typeof envSchema>;
export type NodeEnv = AppEnv["NODE_ENV"];

export interface SafeVisionConfigSnapshot {
  readonly mode: VisionMode;
  readonly geminiLiveEnabled: boolean;
  readonly geminiApiKeyPresent: boolean;
  readonly usdToMyrRate?: number;
  /** Total authorized funded monthly expenditure ceiling (`1..30,000,000` micro-MYR), NOT remaining headroom. */
  readonly availableBudgetMicroMyr?: number;
}

export interface ResolvedVisionRuntimeConfig {
  readonly mode: VisionMode;
  readonly geminiLiveEnabled: boolean;
  /** Server-side secret only; never log, serialize, or expose to clients/children. */
  readonly geminiApiKey?: string;
  readonly usdToMyrRate?: number;
  /** Total authorized funded monthly expenditure ceiling (`1..30,000,000` micro-MYR), NOT remaining headroom. */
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
export function sanitizeVisionSecrets(
  text: string,
  ...apiKeys: (string | null | undefined)[]
): string {
  let out = text;
  for (const apiKey of apiKeys) {
    const trimmedKey = apiKey?.trim();
    if (trimmedKey && trimmedKey.length > 0) {
      out = out.split(trimmedKey).join("[REDACTED_API_KEY]");
    }
  }
  out = out.replace(/(Bearer\s+|AI_API_KEY\s*[:=]\s*["']?)[^\s,"'}\]]+/gi, "$1[REDACTED_API_KEY]");
  out = out.replace(/AIza[0-9A-Za-z_-]{16,}/g, "[REDACTED_API_KEY]");
  out = out.replace(/([?&]key=)([^&\s"'`]+)/gi, "$1[REDACTED_API_KEY]");
  out = out.replace(/(x-goog-api-key\s*[:=]\s*)([^\s,"'}\]]+)/gi, "$1[REDACTED_API_KEY]");
  return out;
}

export interface SafeEducationalExamConfigSnapshot {
  readonly provider: AiProvider;
  readonly geminiLiveEnabled: boolean;
  readonly modelId: string;
  readonly geminiApiKeyPresent: boolean;
  readonly usdToMyrRate?: number;
  /** Total authorized funded monthly expenditure ceiling (`1..30,000,000` micro-MYR), NOT remaining headroom. */
  readonly availableBudgetMicroMyr?: number;
  readonly runCapMicroMyr: number;
}

export type ResolvedEducationalExamRuntimeConfig = (
  | { readonly provider: "openai-compatible"; readonly modelId: string }
  | { readonly provider: "gemini" | "mock"; readonly modelId: SupportedLiveExamGeminiModel }
) & {
  readonly geminiLiveEnabled: boolean;

  /** Server-side secret only; never log, serialize, or expose to clients/children. */
  readonly geminiApiKey?: string;
  readonly usdToMyrRate?: number;
  /** Total authorized funded monthly expenditure ceiling (`1..30,000,000` micro-MYR), NOT remaining headroom. */
  readonly availableBudgetMicroMyr?: number;
  readonly runCapMicroMyr: number;
  readonly safeSnapshot: SafeEducationalExamConfigSnapshot;
};

export function resolveEducationalExamRuntimeConfig(
  env: AppEnv,
): ResolvedEducationalExamRuntimeConfig {
  const provider: AiProvider = env.AI_PROVIDER ?? "mock";
  const geminiLiveEnabled = env.PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED ?? false;
  const modelId: SupportedLiveExamGeminiModel =
    env.PAPERFORGE_EXAM_GEMINI_MODEL ?? "gemini-4-hydrogen";
  const runCapMicroMyr = env.PAPERFORGE_EXAM_RUN_CAP_MICROMYR ?? APPROVED_EXAM_RUN_CAP_MICROMYR;

  const selection =
    provider === "openai-compatible"
      ? ({ provider, modelId: env.AI_MODEL! } as const)
      : ({ provider, modelId } as const);
  const safeSnapshot: SafeEducationalExamConfigSnapshot = {
    ...selection,
    geminiLiveEnabled,
    geminiApiKeyPresent: Boolean(env.GEMINI_API_KEY),
    ...(env.PAPERFORGE_AI_USD_TO_MYR !== undefined
      ? { usdToMyrRate: env.PAPERFORGE_AI_USD_TO_MYR }
      : {}),
    ...(env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR !== undefined
      ? { availableBudgetMicroMyr: env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR }
      : {}),
    runCapMicroMyr,
  };

  return {
    ...selection,
    geminiLiveEnabled,
    ...(env.GEMINI_API_KEY !== undefined ? { geminiApiKey: env.GEMINI_API_KEY } : {}),
    ...(env.PAPERFORGE_AI_USD_TO_MYR !== undefined
      ? { usdToMyrRate: env.PAPERFORGE_AI_USD_TO_MYR }
      : {}),
    ...(env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR !== undefined
      ? { availableBudgetMicroMyr: env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR }
      : {}),
    runCapMicroMyr,
    safeSnapshot,
  };
}

export interface SafeBlueprintExtractionConfigSnapshot {
  readonly mode: "offline" | "live-gemini";
  readonly geminiLiveEnabled: boolean;
  readonly modelId: SupportedLiveExamGeminiModel;
  readonly geminiApiKeyPresent: boolean;
  readonly usdToMyrRate?: number;
  /** Total authorized funded monthly expenditure ceiling (`1..30,000,000` micro-MYR), NOT remaining headroom. */
  readonly availableBudgetMicroMyr?: number;
  readonly runCapMicroMyr: number;
}

export interface ResolvedBlueprintExtractionRuntimeConfig {
  readonly mode: "offline" | "live-gemini";
  readonly geminiLiveEnabled: boolean;
  readonly modelId: SupportedLiveExamGeminiModel;
  /** Server-side secret only; never log, serialize, or expose to clients/children. */
  readonly geminiApiKey?: string;
  readonly usdToMyrRate?: number;
  /** Total authorized funded monthly expenditure ceiling (`1..30,000,000` micro-MYR), NOT remaining headroom. */
  readonly availableBudgetMicroMyr?: number;
  readonly runCapMicroMyr: number;
  readonly safeSnapshot: SafeBlueprintExtractionConfigSnapshot;
}

export function resolveBlueprintExtractionRuntimeConfig(
  env: AppEnv,
): ResolvedBlueprintExtractionRuntimeConfig {
  const geminiLiveEnabled = env.PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED ?? false;
  const mode: "offline" | "live-gemini" = geminiLiveEnabled ? "live-gemini" : "offline";
  const modelId: SupportedLiveExamGeminiModel =
    env.PAPERFORGE_BLUEPRINT_GEMINI_MODEL ?? "gemini-4-hydrogen";
  const runCapMicroMyr =
    env.PAPERFORGE_BLUEPRINT_RUN_CAP_MICROMYR ?? APPROVED_EXAM_RUN_CAP_MICROMYR;

  const safeSnapshot: SafeBlueprintExtractionConfigSnapshot = {
    mode,
    geminiLiveEnabled,
    modelId,
    geminiApiKeyPresent: Boolean(env.GEMINI_API_KEY),
    ...(env.PAPERFORGE_AI_USD_TO_MYR !== undefined
      ? { usdToMyrRate: env.PAPERFORGE_AI_USD_TO_MYR }
      : {}),
    ...(env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR !== undefined
      ? { availableBudgetMicroMyr: env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR }
      : {}),
    runCapMicroMyr,
  };

  return {
    mode,
    geminiLiveEnabled,
    modelId,
    ...(env.GEMINI_API_KEY !== undefined ? { geminiApiKey: env.GEMINI_API_KEY } : {}),
    ...(env.PAPERFORGE_AI_USD_TO_MYR !== undefined
      ? { usdToMyrRate: env.PAPERFORGE_AI_USD_TO_MYR }
      : {}),
    ...(env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR !== undefined
      ? { availableBudgetMicroMyr: env.PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR }
      : {}),
    runCapMicroMyr,
    safeSnapshot,
  };
}

const SENSITIVE_CHILD_ENV_EXACT = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
]);

const SENSITIVE_CHILD_ENV_PREFIXES = [
  "AI_",
  "GOOGLE_GENAI_",
  "GOOGLE_GEMINI_",
  "GOOGLE_VERTEX_",
  "GOOGLE_CLOUD_",
  "PAPERFORGE_GEMINI_",
  "PAPERFORGE_ADMIN_",
  "PAPERFORGE_DEV_EDUCATOR_",
  "PAPERFORGE_VISION_",
  "PAPERFORGE_EXAM_",
  "PAPERFORGE_BLUEPRINT_",
  "PAPERFORGE_SLIDES_",
  "PAPERFORGE_AI_",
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
      if (field.endsWith("_PASSWORD")) return `${field}: expected 8 to 128 characters`;
      return `${field}: ${sanitizeVisionSecrets(issue.message, rawEnv.GEMINI_API_KEY, rawEnv.AI_API_KEY)}`;
    });
    throw new EnvValidationError(issues);
  }

  const env = result.data;
  if (env.NODE_ENV !== "production") {
    for (const key of Object.keys(DEV_ACCOUNT_DEFAULTS) as (keyof typeof DEV_ACCOUNT_DEFAULTS)[])
      env[key] ??= DEV_ACCOUNT_DEFAULTS[key];
  }
  return env;
}
