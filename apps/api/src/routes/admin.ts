import {
  AdminDiagnosticsSchema,
  AdminUserListResponseSchema,
  AdminUserResponseSchema,
  AdminUserUpdateSchema,
  AuthUserSchema,
  DeletedResponseSchema,
} from "@paperforge/shared";
import { Hono, type Context } from "hono";
import type { AppEnv } from "../config/env.js";
import { CURRENT_DATABASE_SCHEMA_VERSION } from "../infrastructure/database/index.js";
import {
  AccountGuardError,
  type createAccountRepositories,
} from "../infrastructure/database/accounts.js";
import { createErrorResponse } from "../middleware/errors.js";
import { readJsonRequest } from "../middleware/json.js";

const missing = (c: Context) => createErrorResponse(c, 404, "NOT_FOUND", "Account not found.");
const invalidId = (c: Context) =>
  createErrorResponse(c, 400, "VALIDATION_ERROR", "Invalid account ID.");
const guardError = (c: Context, error: AccountGuardError) =>
  createErrorResponse(c, error.reason === "access" ? 403 : 409, "HTTP_ERROR", error.message);

function safeBaseUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  const url = new URL(rawUrl);
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.href.replace(/\/+$/, "");
}

export function createAdminRoutes(
  config: AppEnv,
  users: ReturnType<typeof createAccountRepositories>["users"],
  sourceWorkBusy: () => boolean,
) {
  const routes = new Hono();
  const aiProvider = config.AI_PROVIDER ?? "mock";
  const aiModel =
    aiProvider === "openai-compatible"
      ? config.AI_MODEL
      : aiProvider === "gemini"
        ? config.PAPERFORGE_EXAM_GEMINI_MODEL
        : undefined;
  routes.get("/users", (c) => c.json(AdminUserListResponseSchema.parse({ users: users.list() })));
  routes.patch("/users/:userId", async (c) => {
    const id = AuthUserSchema.shape.id.safeParse(c.req.param("userId"));
    if (!id.success) return invalidId(c);
    const body = await readJsonRequest(c, AdminUserUpdateSchema, "Invalid account details.");
    if (body.response) return body.response;
    try {
      const user = users.update(id.data.toLowerCase(), body.data);
      return user ? c.json(AdminUserResponseSchema.parse({ user })) : missing(c);
    } catch (error) {
      if (error instanceof AccountGuardError) return guardError(c, error);
      throw error;
    }
  });
  routes.delete("/users/:userId", (c) => {
    const id = AuthUserSchema.shape.id.safeParse(c.req.param("userId"));
    if (!id.success) return invalidId(c);
    if (sourceWorkBusy()) {
      return createErrorResponse(
        c,
        409,
        "HTTP_ERROR",
        "PaperForge is processing a document or running an authoring operation. Wait for it to finish, then try again.",
      );
    }
    try {
      if (!users.delete(id.data.toLowerCase())) return missing(c);
    } catch (error) {
      if (error instanceof AccountGuardError) return guardError(c, error);
      if (!(error instanceof AggregateError)) throw error;
      c.header("X-PaperForge-Cleanup", "incomplete");
      console.error("Account deleted but private file cleanup was incomplete.");
    }
    return c.json(DeletedResponseSchema.parse({ deleted: true, id: id.data }));
  });
  routes.get("/diagnostics", (c) =>
    c.json(
      AdminDiagnosticsSchema.parse({
        status: "ok",
        nodeEnv: config.NODE_ENV,
        aiProvider,
        aiModel: aiModel ?? null,
        aiBaseUrl: safeBaseUrl(config.AI_BASE_URL),
        visionMode: config.PAPERFORGE_VISION_MODE ?? "native-only",
        databaseSchemaVersion: CURRENT_DATABASE_SCHEMA_VERSION,
        counts: users.diagnosticsCounts(),
      }),
    ),
  );
  return routes;
}
