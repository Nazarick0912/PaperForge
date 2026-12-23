import {
  AuthConfigResponseSchema,
  AuthUserResponseSchema,
  LogoutResponseSchema,
  type LoginRequest,
  type RegisterRequest,
} from "@paperforge/shared";

import { apiRequest } from "./client";

const AUTH_PATH = "/api/v1/auth";

export function getAuthConfig(signal?: AbortSignal) {
  return apiRequest({ path: `${AUTH_PATH}/config`, schema: AuthConfigResponseSchema, signal });
}

export async function registerAccount(
  { email, password, displayName }: RegisterRequest,
  signal?: AbortSignal,
) {
  const { user } = await apiRequest({
    path: `${AUTH_PATH}/register`,
    method: "POST",
    body: { email, password, displayName },
    schema: AuthUserResponseSchema,
    signal,
  });
  return user;
}

export async function login({ email, password }: LoginRequest, signal?: AbortSignal) {
  const { user } = await apiRequest({
    path: `${AUTH_PATH}/login`,
    method: "POST",
    body: { email, password },
    schema: AuthUserResponseSchema,
    signal,
  });
  return user;
}

export function logout(signal?: AbortSignal) {
  return apiRequest({
    path: `${AUTH_PATH}/logout`,
    method: "POST",
    schema: LogoutResponseSchema,
    signal,
  });
}

export async function getCurrentUser(signal?: AbortSignal) {
  const { user } = await apiRequest({
    path: `${AUTH_PATH}/me`,
    schema: AuthUserResponseSchema,
    signal,
  });
  return user;
}
