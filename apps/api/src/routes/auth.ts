import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import {
  AuthConfigResponseSchema,
  AuthUserResponseSchema,
  RegisterRequestSchema,
  LoginRequestSchema,
  LogoutResponseSchema,
} from "@paperforge/shared";
import type { AppEnv } from "../config/env.js";
import { DuplicateEmailError } from "../infrastructure/database/accounts.js";
import { requireSession, sessionCookie } from "../middleware/auth.js";
import { createErrorResponse } from "../middleware/errors.js";
import { readBoundedJsonBody, isJsonContentType } from "../middleware/json.js";
import { createLocalOnlyMiddleware } from "../middleware/local-only.js";
import { devAccounts, sessionSeconds, type AuthService } from "../services/auth.js";

function cookie(c: Context, token: string) {
  setCookie(c, sessionCookie, token, {
    httpOnly: true,
    path: "/",
    sameSite: "Lax",
    secure: new URL(c.req.url).protocol === "https:",
    maxAge: token ? sessionSeconds : 0,
  });
}
export function createAuthRoutes(env: AppEnv, auth?: AuthService) {
  const routes = new Hono();
  const localOnly = createLocalOnlyMiddleware(env);
  routes.get("/config", localOnly, (c) => {
    const enabled = env.NODE_ENV === "development";
    return c.json(
      AuthConfigResponseSchema.parse({
        devQuickFillEnabled: enabled,
        devAccounts: enabled ? devAccounts(env) : [],
      }),
    );
  });
  for (const action of ["login", "register"] as const) {
    routes.post("/" + action, localOnly, async (c) => {
      if (!auth) return createErrorResponse(c, 401, "HTTP_ERROR", "Sign in to continue.");
      if (!isJsonContentType(c.req.header("content-type")))
        return createErrorResponse(c, 415, "HTTP_ERROR", "Expected JSON.");
      const body = await readBoundedJsonBody(c.req.raw, 8192, c.req.raw.signal);
      if (!body.ok)
        return body.kind === "too-large"
          ? createErrorResponse(c, 413, "HTTP_ERROR", "Payload too large")
          : createErrorResponse(c, 400, "INVALID_JSON", "Malformed JSON request body");
      const invalid = () =>
        createErrorResponse(c, 400, "VALIDATION_ERROR", "Invalid account details.");
      try {
        if (action === "register") {
          const request = RegisterRequestSchema.safeParse(body.data);
          if (!request.success) return invalid();
          const result = await auth.register(request.data);
          if (!result) return createErrorResponse(c, 401, "HTTP_ERROR", "Sign in to continue.");
          cookie(c, result.token);
          return c.json(AuthUserResponseSchema.parse({ user: result.user }), 201);
        }
        const request = LoginRequestSchema.safeParse(body.data);
        if (!request.success) return invalid();
        const result = await auth.login(request.data);
        if (!result) return createErrorResponse(c, 401, "HTTP_ERROR", "Invalid email or password.");
        if (result === "disabled")
          return createErrorResponse(c, 403, "HTTP_ERROR", "Account disabled.");
        cookie(c, result.token);
        return c.json(AuthUserResponseSchema.parse({ user: result.user }));
      } catch (error) {
        if (error instanceof DuplicateEmailError)
          return createErrorResponse(c, 409, "HTTP_ERROR", "Email already registered.");
        throw error;
      }
    });
  }
  routes.post("/logout", localOnly, (c) => {
    auth?.logout(getCookie(c, sessionCookie));
    cookie(c, "");
    return c.json(LogoutResponseSchema.parse({ ok: true }));
  });
  routes.get("/me", requireSession(auth), localOnly, (c) =>
    c.json(AuthUserResponseSchema.parse({ user: c.get("authUser") })),
  );
  return routes;
}
