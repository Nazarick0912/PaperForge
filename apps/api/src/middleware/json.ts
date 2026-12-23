import { isTokenValid, isTypeValid, parse as parseContentType } from "content-type";
import type { Context } from "hono";
import type { z } from "zod";
import { createErrorResponse } from "./errors.js";

export async function readJsonRequest<T>(
  c: Context,
  schema: z.ZodType<T>,
  message: string,
  maxBytes = 16 * 1024,
) {
  if (!isJsonContentType(c.req.header("content-type"))) {
    return { response: createErrorResponse(c, 400, "VALIDATION_ERROR", message) };
  }
  const body = await readBoundedJsonBody(c.req.raw, maxBytes, c.req.raw.signal);
  if (!body.ok) {
    return {
      response:
        body.kind === "too-large"
          ? createErrorResponse(c, 413, "HTTP_ERROR", "Payload too large.")
          : createErrorResponse(c, 400, "INVALID_JSON", "Malformed JSON request body"),
    };
  }
  const parsed = schema.safeParse(body.data);
  return parsed.success
    ? { data: parsed.data }
    : { response: createErrorResponse(c, 400, "VALIDATION_ERROR", message) };
}

function isOptionalWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09;
}

function isQdText(code: number): boolean {
  return (
    code === 0x09 ||
    code === 0x20 ||
    code === 0x21 ||
    (code >= 0x23 && code <= 0x5b) ||
    (code >= 0x5d && code <= 0x7e) ||
    (code >= 0x80 && code <= 0xff)
  );
}

function isQuotedPairChar(code: number): boolean {
  return (
    code === 0x09 ||
    code === 0x20 ||
    (code >= 0x21 && code <= 0x7e) ||
    (code >= 0x80 && code <= 0xff)
  );
}

/**
 * Validates RFC 9110 §5.6.6 `parameters = *( OWS ";" OWS [ parameter ] )`.
 * Permits optional empty parameter slots (e.g. `application/json;` or
 * `application/json;;charset=utf-8`), while rejecting malformed parameter names,
 * unquoted invalid tokens, missing values, and unterminated or trailing-garbage quoted strings.
 */
function hasValidRfc9110Parameters(header: string, startIndex: number): boolean {
  const length = header.length;
  let index = startIndex;

  while (index < length) {
    if (header.charCodeAt(index) !== 0x3b /* ; */) {
      return false;
    }
    index++;

    while (index < length && isOptionalWhitespace(header.charCodeAt(index))) {
      index++;
    }

    if (index >= length) {
      return true;
    }
    if (header.charCodeAt(index) === 0x3b /* ; */) {
      continue;
    }

    const nameStart = index;
    while (
      index < length &&
      header.charCodeAt(index) !== 0x3d /* = */ &&
      header.charCodeAt(index) !== 0x3b /* ; */
    ) {
      index++;
    }

    if (index >= length || header.charCodeAt(index) !== 0x3d /* = */) {
      return false;
    }

    if (!isTokenValid(header, nameStart, index)) {
      return false;
    }

    index++; // Skip "="

    if (index >= length) {
      return false;
    }

    if (header.charCodeAt(index) === 0x22 /* " */) {
      index++;
      let closed = false;

      while (index < length) {
        const code = header.charCodeAt(index);
        if (code === 0x22 /* " */) {
          index++;
          closed = true;
          break;
        }

        if (code === 0x5c /* \ */) {
          if (index + 1 >= length || !isQuotedPairChar(header.charCodeAt(index + 1))) {
            return false;
          }
          index += 2;
          continue;
        }

        if (!isQdText(code)) {
          return false;
        }
        index++;
      }

      if (!closed) {
        return false;
      }
    } else {
      const valueStart = index;
      while (
        index < length &&
        header.charCodeAt(index) !== 0x3b /* ; */ &&
        !isOptionalWhitespace(header.charCodeAt(index))
      ) {
        index++;
      }

      if (!isTokenValid(header, valueStart, index)) {
        return false;
      }
    }

    while (index < length && isOptionalWhitespace(header.charCodeAt(index))) {
      index++;
    }
  }

  return true;
}

export function isJsonContentType(contentTypeHeader: string | undefined): boolean {
  if (!contentTypeHeader) {
    return false;
  }

  let parsed;
  try {
    parsed = parseContentType(contentTypeHeader, { parameters: false });
  } catch {
    return false;
  }

  if (parsed.type !== "application/json" || !isTypeValid(parsed.type)) {
    return false;
  }

  if (parsed.index >= contentTypeHeader.length) {
    return true;
  }

  return hasValidRfc9110Parameters(contentTypeHeader, parsed.index);
}

export type BoundedJsonReadResult =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly kind: "too-large" | "invalid-json" | "aborted" };

/**
 * Reads and parses a UTF-8 JSON request body up to `maxBytes`, enforcing the byte cap on both the
 * declared `Content-Length` header and streamed bytes while honoring cooperative abort signals.
 */
export async function readBoundedJsonBody(
  request: Request,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<BoundedJsonReadResult> {
  if (signal?.aborted) {
    return { ok: false, kind: "aborted" };
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null && /^\d+$/.test(contentLengthHeader.trim())) {
    const declaredLength = Number.parseInt(contentLengthHeader.trim(), 10);
    if (declaredLength > maxBytes) {
      await request.body?.cancel();
      return { ok: false, kind: "too-large" };
    }
  }

  if (!request.body) {
    return { ok: false, kind: "invalid-json" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  const onAbort = (): void => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel();
        return { ok: false, kind: "aborted" };
      }
      const chunk = await reader.read();
      if (signal?.aborted) {
        await reader.cancel();
        return { ok: false, kind: "aborted" };
      }
      if (chunk.done) {
        break;
      }
      totalBytes += chunk.value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return { ok: false, kind: "too-large" };
      }
      chunks.push(chunk.value);
    }
  } catch {
    if (signal?.aborted) {
      return { ok: false, kind: "aborted" };
    }
    return { ok: false, kind: "invalid-json" };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return { ok: false, kind: "invalid-json" };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(combined);
    return { ok: true, data: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, kind: "invalid-json" };
  }
}
