import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../config/env.js";
import { createErrorResponse } from "./errors.js";

export interface LocalOnlyMiddlewareOptions {
  readonly intentHeader?: string;
  readonly intentValue?: string;
  readonly deniedMessage?: string;
  readonly protectedMethods?: readonly string[];
}

/**
 * Enforces PaperForge's local-only loopback Host check, `Cache-Control: no-store`, and same-origin
 * custom intent header guard on state-changing or compute-triggering HTTP endpoints.
 */
export function createLocalOnlyMiddleware(
  config: AppEnv,
  options: LocalOnlyMiddlewareOptions = {},
): MiddlewareHandler {
  const hosts = new Set([new URL("http://" + config.HOST + ":" + config.PORT).host]);
  // Vite's development proxy preserves the original Host. Production only uses the API host.
  if (config.NODE_ENV === "development") {
    hosts.add("127.0.0.1:5173");
  }
  const stateChanging = new Set(["POST", "PUT", "PATCH", "DELETE"]);
  const intentMethods = new Set(options.protectedMethods ?? ["POST", "DELETE"]);

  return async (c, next) => {
    c.header("Cache-Control", "no-store");
    const host = c.req.header("host");
    if (!host || !hosts.has(host)) {
      return createErrorResponse(
        c,
        403,
        "HTTP_ERROR",
        "Use the configured PaperForge loopback address.",
      );
    }
    const origin = c.req.header("origin");
    const protectedMethod = intentMethods.has(c.req.method);
    if (
      (protectedMethod &&
        options.intentHeader !== undefined &&
        c.req.header(options.intentHeader) !== options.intentValue) ||
      (origin !== undefined && origin !== "http://" + host) ||
      ((protectedMethod || stateChanging.has(c.req.method)) &&
        origin === undefined &&
        c.req.header("sec-fetch-site") !== undefined)
    ) {
      return createErrorResponse(
        c,
        403,
        "HTTP_ERROR",
        options.deniedMessage ?? "Use a same-origin request.",
      );
    }
    await next();
  };
}
