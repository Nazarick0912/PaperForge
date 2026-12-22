import {
  AdminDiagnosticsSchema,
  AdminUsersResponseSchema,
  AdminUserResponseSchema,
  DeleteResponseSchema,
  sessionRequest,
  withMatchingId,
  type AdminUserPatch,
} from "./overhaul-contracts";

const USERS_PATH = "/api/v1/admin/users";

export function listUsers(signal?: AbortSignal) {
  return sessionRequest({ path: USERS_PATH, schema: AdminUsersResponseSchema, signal });
}

export function updateUser(id: string, patch: AdminUserPatch, signal?: AbortSignal) {
  return sessionRequest({
    path: `${USERS_PATH}/${encodeURIComponent(id)}`,
    method: "PATCH",
    body: patch,
    schema: withMatchingId(AdminUserResponseSchema, (user) => user.id, id),
    signal,
  });
}

export function deleteUser(id: string, signal?: AbortSignal) {
  return sessionRequest({
    path: `${USERS_PATH}/${encodeURIComponent(id)}`,
    method: "DELETE",
    schema: DeleteResponseSchema(id),
    signal,
  });
}

export function getDiagnostics(signal?: AbortSignal) {
  return sessionRequest({
    path: "/api/v1/admin/diagnostics",
    schema: AdminDiagnosticsSchema,
    signal,
  });
}
