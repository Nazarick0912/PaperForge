import { z } from "zod";

export const UserRoleSchema = z.enum(["educator", "admin"]);
export const EmailAddressSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());
export const DisplayNameSchema = z.string().trim().min(1).max(80);

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
export const NewPasswordSchema = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);

export const AuthUserSchema = z.strictObject({
  id: z.uuidv4(),
  email: EmailAddressSchema,
  displayName: DisplayNameSchema,
  role: UserRoleSchema,
  disabled: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const AuthUserResponseSchema = z.strictObject({ user: AuthUserSchema });

export const RegisterRequestSchema = z.object({
  email: EmailAddressSchema,
  password: NewPasswordSchema,
  displayName: DisplayNameSchema,
});

export const LoginRequestSchema = z.strictObject({
  email: EmailAddressSchema,
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});

export const LogoutResponseSchema = z.strictObject({ ok: z.literal(true) });

export const AuthConfigResponseSchema = z.strictObject({
  devQuickFillEnabled: z.boolean(),
  devAccounts: z.array(
    z.strictObject({
      label: z.string(),
      role: UserRoleSchema,
      email: EmailAddressSchema,
      password: z.string(),
    }),
  ),
});

export type UserRole = z.infer<typeof UserRoleSchema>;
export type EmailAddress = z.infer<typeof EmailAddressSchema>;
export type DisplayName = z.infer<typeof DisplayNameSchema>;
export type NewPassword = z.infer<typeof NewPasswordSchema>;
export type AuthUser = z.infer<typeof AuthUserSchema>;
export type AuthUserResponse = z.infer<typeof AuthUserResponseSchema>;
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;
export type LoginRequest = z.infer<typeof LoginRequestSchema>;
export type LogoutResponse = z.infer<typeof LogoutResponseSchema>;
export type AuthConfigResponse = z.infer<typeof AuthConfigResponseSchema>;
