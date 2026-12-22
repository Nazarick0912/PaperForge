import {
  AuthConfigSchema,
  AuthUserResponseSchema,
  LogoutResponseSchema,
  sessionRequest,
} from "./overhaul-contracts";

const AUTH_PATH = "/api/v1/auth";

export function getAuthConfig(signal?: AbortSignal) {
  return sessionRequest({ path: `${AUTH_PATH}/config`, schema: AuthConfigSchema, signal });
}

export function registerAccount(
  { email, password, displayName }: { email: string; password: string; displayName: string },
  signal?: AbortSignal,
) {
  return sessionRequest({
    path: `${AUTH_PATH}/register`,
    method: "POST",
    body: { email, password, displayName },
    schema: AuthUserResponseSchema,
    signal,
  });
}

export function login(
  { email, password }: { email: string; password: string },
  signal?: AbortSignal,
) {
  return sessionRequest({
    path: `${AUTH_PATH}/login`,
    method: "POST",
    body: { email, password },
    schema: AuthUserResponseSchema,
    signal,
  });
}

export function logout(signal?: AbortSignal) {
  return sessionRequest({
    path: `${AUTH_PATH}/logout`,
    method: "POST",
    schema: LogoutResponseSchema,
    signal,
  });
}

export function getCurrentUser(signal?: AbortSignal) {
  return sessionRequest({ path: `${AUTH_PATH}/me`, schema: AuthUserResponseSchema, signal });
}
