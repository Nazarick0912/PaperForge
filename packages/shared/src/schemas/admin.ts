import { z } from "zod";
import { AuthUserSchema } from "./auth.js";

export const AdminUserCountsSchema = z.strictObject({
  courses: z.int().nonnegative(),
  sources: z.int().nonnegative(),
  assessments: z.int().nonnegative(),
  slideDecks: z.int().nonnegative(),
});

export const AdminUserSummarySchema = AuthUserSchema.extend({ counts: AdminUserCountsSchema });
export const AdminUserListResponseSchema = z.strictObject({
  users: z.array(AdminUserSummarySchema),
});

export const AdminUserUpdateSchema = AuthUserSchema.pick({
  role: true,
  disabled: true,
  displayName: true,
})
  .partial()
  .refine(
    ({ role, disabled, displayName }) =>
      role !== undefined || disabled !== undefined || displayName !== undefined,
    "Provide at least one user field to update",
  );

export const AdminUserResponseSchema = z.strictObject({ user: AdminUserSummarySchema });
export const DeletedResponseSchema = z.strictObject({ deleted: z.literal(true), id: z.uuidv4() });

export const AdminDiagnosticsSchema = z.strictObject({
  status: z.literal("ok"),
  nodeEnv: z.enum(["development", "test", "production"]),
  aiProvider: z.string(),
  aiModel: z.string().nullable(),
  aiBaseUrl: z.string().nullable(),
  visionMode: z.string(),
  databaseSchemaVersion: z.int(),
  counts: AdminUserCountsSchema.extend({
    users: z.int().nonnegative(),
    educators: z.int().nonnegative(),
    admins: z.int().nonnegative(),
  }),
});

export type AdminUserCounts = z.infer<typeof AdminUserCountsSchema>;
export type AdminUserSummary = z.infer<typeof AdminUserSummarySchema>;
export type AdminUserListResponse = z.infer<typeof AdminUserListResponseSchema>;
export type AdminUserUpdate = z.infer<typeof AdminUserUpdateSchema>;
export type AdminUserResponse = z.infer<typeof AdminUserResponseSchema>;
export type DeletedResponse = z.infer<typeof DeletedResponseSchema>;
export type AdminDiagnostics = z.infer<typeof AdminDiagnosticsSchema>;
