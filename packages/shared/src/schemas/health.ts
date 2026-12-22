import { z } from "zod";

export const HealthResponseSchema = z.strictObject({
  data: z.strictObject({
    status: z.literal("ok"),
    ai: z
      .strictObject({
        provider: z.literal("openai-compatible"),
        modelId: z.string().trim().min(1).max(128),
      })
      .optional(),
  }),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
