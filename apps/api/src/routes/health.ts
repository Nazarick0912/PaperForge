import type { HealthResponse } from "@paperforge/shared";
import { Hono } from "hono";

export function createHealthRoutes(ai?: HealthResponse["data"]["ai"]): Hono {
  const routes = new Hono();

  routes.get("/", (c) => {
    const payload = {
      data: {
        status: "ok",
        ...(ai ? { ai } : {}),
      },
    } satisfies HealthResponse;

    return c.json(payload, 200);
  });

  return routes;
}
