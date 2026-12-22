import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { AuthUser } from "@paperforge/shared";
import { runAsOwner } from "../infrastructure/database/ownership.js";
import type { AuthService } from "../services/auth.js";
import { createErrorResponse } from "./errors.js";

declare module "hono" {
  interface ContextVariableMap {
    authUser: AuthUser;
  }
}
export const sessionCookie = "pf_session";
export function requireSession(auth?: Pick<AuthService, "authenticate">): MiddlewareHandler {
  return async (c, next) => {
    c.header("Cache-Control", "no-store");
    const user = auth?.authenticate(getCookie(c, sessionCookie));
    if (!user || user.disabled)
      return createErrorResponse(c, 401, "HTTP_ERROR", "Sign in to continue.");
    c.set("authUser", user);
    await runAsOwner(user.id, next);
  };
}
export const requireAdmin: MiddlewareHandler = async (c, next) => {
  if (c.get("authUser")?.role !== "admin")
    return createErrorResponse(c, 403, "HTTP_ERROR", "Administrator access required.");
  await next();
};
