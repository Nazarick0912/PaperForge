import { randomUUID } from "node:crypto";
import type { AuthUser } from "@paperforge/shared";
import { runAsOwner, type openLocalPersistence } from "../../src/infrastructure/database/index.js";
import type { AuthService } from "../../src/services/auth.js";

// Pass {auth: testAuth()} for fakes. With SQLite, use const auth = testAuth(local.repositories),
// pass {auth} to createApp, and wrap any direct fixture writes in auth.asOwner(() => ...).
export function testAuth(
  repositories?: Pick<ReturnType<typeof openLocalPersistence>["repositories"], "users">,
) {
  const email = "signed-in@example.test";
  const now = new Date().toISOString();
  const user: AuthUser = repositories
    ? (repositories.users.byEmail(email)?.user ??
      repositories.users.create({
        email,
        role: "educator",
        displayName: "Test",
        passwordHash: "unusable",
      }))
    : {
        id: randomUUID(),
        email,
        displayName: "Test",
        role: "educator",
        disabled: false,
        createdAt: now,
        updatedAt: now,
      };
  const auth: AuthService = {
    authenticate: () => user,
    login: async () => undefined,
    register: async () => undefined,
    logout: () => {},
  };
  return { ...auth, user, asOwner: <T>(fn: () => T) => runAsOwner(user.id, fn) };
}

export function asTestOwner<T>(
  persistence: Pick<ReturnType<typeof openLocalPersistence>, "repositories">,
  fn: () => T,
): T {
  return testAuth(persistence.repositories).asOwner(fn);
}
