import { z } from "zod";
import { NativeOfficeExtractionLimitsSchema } from "./limits.js";

export const OfficeWorkerFormatSchema = z.enum(["docx", "pptx"]);
export type OfficeWorkerFormat = z.infer<typeof OfficeWorkerFormatSchema>;

export const ParentToOfficeWorkerStartMessageSchema = z.strictObject({
  type: z.literal("start"),
  jobId: z.string().min(1),
  fileName: z.string().min(1),
  format: OfficeWorkerFormatSchema,
  expectedByteLength: z.number().int().positive(),
  limits: NativeOfficeExtractionLimitsSchema,
  visualStagingDir: z.string().min(1).optional(),
});

export const ParentToOfficeWorkerCancelMessageSchema = z.strictObject({
  type: z.literal("cancel"),
  jobId: z.string().min(1),
  reason: z.string().min(1),
});

export const ParentToOfficeWatchdogTerminateMessageSchema = z.strictObject({
  type: z.literal("terminate"),
  jobId: z.string().min(1),
  reason: z.string().min(1),
  immediateHardKill: z.boolean(),
});

export const ParentToOfficeWorkerMessageSchema = z.discriminatedUnion("type", [
  ParentToOfficeWorkerStartMessageSchema,
  ParentToOfficeWorkerCancelMessageSchema,
]);

export type ParentToOfficeWorkerMessage = z.infer<typeof ParentToOfficeWorkerMessageSchema>;

export const ParentToOfficeWatchdogMessageSchema = z.discriminatedUnion("type", [
  ParentToOfficeWorkerStartMessageSchema,
  ParentToOfficeWorkerCancelMessageSchema,
  ParentToOfficeWatchdogTerminateMessageSchema,
]);

export type ParentToOfficeWatchdogMessage = z.infer<typeof ParentToOfficeWatchdogMessageSchema>;

export const OfficeWorkerErrorCodeSchema = z.enum([
  "INVALID_INPUT",
  "UNSUPPORTED_FORMAT",
  "INVALID_OUTPUT",
  "PROVIDER_UNAVAILABLE",
  "CANCELLED",
  "INTERNAL_ERROR",
]);

export const OfficeWorkerToParentMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("ready"),
    jobId: z.string().min(1),
  }),
  z.strictObject({
    type: z.literal("result"),
    jobId: z.string().min(1),
    payloadJson: z.string().min(2),
  }),
  z.strictObject({
    type: z.literal("error"),
    jobId: z.string().min(1),
    code: OfficeWorkerErrorCodeSchema,
    message: z.string().min(1),
    retryable: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("watchdog-worker-spawned"),
    jobId: z.string().min(1),
    workerPid: z.number().int().positive().optional(),
  }),
  z.strictObject({
    type: z.literal("watchdog-worker-exited"),
    jobId: z.string().min(1),
    workerPid: z.number().int().positive().optional(),
    exitCode: z.number().int().nullable(),
    exitSignal: z.string().min(1).nullable(),
    forcedKill: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("watchdog-spawn-error"),
    jobId: z.string().min(1),
    message: z.string().min(1),
  }),
]);

export type OfficeWorkerToParentMessage = z.infer<typeof OfficeWorkerToParentMessageSchema>;
