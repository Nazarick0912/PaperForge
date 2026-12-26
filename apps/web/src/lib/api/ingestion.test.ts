import { expect, it } from "vitest";
import { ApiClientError } from "./errors";
import { busyWaitMs } from "./ingestion";

function refusal(status: number, apiCode: "INGESTION_BUSY" | "HTTP_ERROR", retryAfter?: string) {
  return new ApiClientError({
    kind: "http",
    status,
    apiCode,
    message: "Refused.",
    headers: new Headers(retryAfter === undefined ? {} : { "Retry-After": retryAfter }),
  });
}

it.each([
  ["5", 5000],
  ["600", 60_000],
  ["soon", 0],
  [undefined, 0],
])("reads a busy refusal with Retry-After %s as a wait of %s ms", (retryAfter, wait) => {
  expect(busyWaitMs(refusal(409, "INGESTION_BUSY", retryAfter))).toBe(wait);
});

it("treats only a 409 with the busy code as retryable", () => {
  expect(busyWaitMs(refusal(503, "INGESTION_BUSY", "5"))).toBeUndefined();
  expect(busyWaitMs(refusal(409, "HTTP_ERROR", "5"))).toBeUndefined();
  expect(busyWaitMs(new Error("Refused."))).toBeUndefined();
});
