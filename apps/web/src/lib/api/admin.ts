import {
  AdminDiagnosticsSchema,
  AdminUserListResponseSchema,
  AdminUserResponseSchema,
  DeletedResponseSchema,
  type AdminUserUpdate,
} from "@paperforge/shared";

import { apiRequest } from "./client";

const USERS_PATH = "/api/v1/admin/users";

export async function listUsers(signal?: AbortSignal) {
  const { users } = await apiRequest({
    path: USERS_PATH,
    schema: AdminUserListResponseSchema,
    signal,
  });
  return users;
}

export async function updateUser(id: string, patch: AdminUserUpdate, signal?: AbortSignal) {
  const { user } = await apiRequest({
    path: `${USERS_PATH}/${encodeURIComponent(id)}`,
    method: "PATCH",
    body: patch,
    schema: AdminUserResponseSchema.refine(
      ({ user }) => user.id.toLowerCase() === id.toLowerCase(),
    ),
    signal,
  });
  return user;
}

export function deleteUser(id: string, signal?: AbortSignal) {
  return apiRequest({
    path: `${USERS_PATH}/${encodeURIComponent(id)}`,
    method: "DELETE",
    schema: DeletedResponseSchema.refine((result) => result.id.toLowerCase() === id.toLowerCase()),
    signal,
  });
}

export function getDiagnostics(signal?: AbortSignal) {
  return apiRequest({
    path: "/api/v1/admin/diagnostics",
    schema: AdminDiagnosticsSchema,
    signal,
  });
}
