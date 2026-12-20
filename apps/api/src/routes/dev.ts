import { EchoRequestSchema, type EchoResponse } from "@paperforge/shared";
import { Hono } from "hono";
import { createErrorResponse } from "../middleware/errors.js";
import { isJsonContentType } from "../middleware/json.js";

export { isJsonContentType };

export function createDevRoutes(): Hono {
  const routes = new Hono();

  routes.post("/echo", async (c) => {
    if (!isJsonContentType(c.req.header("content-type"))) {
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Invalid request data");
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return createErrorResponse(c, 400, "INVALID_JSON", "Malformed JSON request body");
    }

    const parsed = EchoRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return createErrorResponse(c, 400, "VALIDATION_ERROR", "Invalid request data");
    }

    const payload = {
      data: {
        message: parsed.data.message,
      },
    } satisfies EchoResponse;

    return c.json(payload, 200);
  });

  return routes;
}
