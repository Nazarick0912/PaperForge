import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { z } from "zod";
import type { LiveExamGenerationController } from "./live-exam-generation.js";

export const EXAM_SETTLEMENT_ADMIN_DESCRIPTOR_FILE = "exam-settlement-admin.json";
export const EXAM_SETTLEMENT_ADMIN_INTENT_HEADER = "x-paperforge-admin-intent";
export const EXAM_SETTLEMENT_ADMIN_INTENT_VALUE = "exam-settlement-recovery";

const MAX_RETRY_BODY_BYTES = 1024;
const UuidV4ParamSchema = z.uuidv4();
const RetrySettlementRequestSchema = z.strictObject({
  attemptId: z.uuidv4(),
});

const BROWSER_FORBIDDEN_HEADERS = [
  "origin",
  "referer",
  "cookie",
  "sec-fetch-site",
  "sec-fetch-dest",
  "sec-fetch-user",
] as const;

export interface ExamSettlementAdminDescriptor {
  readonly version: 1;
  readonly pid: number;
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly token: string;
  readonly startedAt: string;
}

export interface ExamSettlementAdminServerHandle {
  readonly descriptorPath: string;
  readonly descriptor: ExamSettlementAdminDescriptor;
  close(): Promise<void>;
}

function sendJson(res: http.ServerResponse, status: number, body: Record<string, unknown>): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  });
  res.end(payload);
}

function timingSafeMatches(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(providedBuf, expectedBuf);
}

function assertPhysicalDirectory(dirPath: string): void {
  const stats = lstatSync(dirPath, { throwIfNoEntry: false });
  if (stats === undefined) {
    mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    const created = lstatSync(dirPath, { throwIfNoEntry: false });
    if (!created || !created.isDirectory() || created.isSymbolicLink()) {
      throw new Error("Operator admin directory must be a physical directory.");
    }
    return;
  }
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error("Operator admin directory must be a physical directory.");
  }
}

function writeDescriptorAtomically(
  descriptorPath: string,
  descriptor: ExamSettlementAdminDescriptor,
): void {
  const existing = lstatSync(descriptorPath, { throwIfNoEntry: false });
  if (existing !== undefined && (!existing.isFile() || existing.isSymbolicLink())) {
    throw new Error("Refusing to overwrite non-regular operator admin descriptor.");
  }
  const tmpPath = `${descriptorPath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = openSync(tmpPath, "wx", 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify(descriptor, null, 2)}\n`, "utf8");
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmpPath, descriptorPath);
  } catch (error) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Best-effort cleanup of temp descriptor file.
    }
    throw error;
  }
}

function removeOwnedDescriptorSafely(
  descriptorPath: string,
  expectedPid: number,
  expectedToken: string,
): void {
  try {
    const stats = lstatSync(descriptorPath, { throwIfNoEntry: false });
    if (!stats || !stats.isFile() || stats.isSymbolicLink()) {
      return;
    }
    const raw = JSON.parse(
      readFileSync(descriptorPath, "utf8"),
    ) as Partial<ExamSettlementAdminDescriptor>;
    if (
      raw.pid === expectedPid &&
      typeof raw.token === "string" &&
      timingSafeMatches(raw.token, expectedToken)
    ) {
      unlinkSync(descriptorPath);
    }
  } catch {
    // Best-effort cleanup on shutdown; never mask shutdown completion.
  }
}

function readBoundedJsonBody(
  req: http.IncomingMessage,
): Promise<
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly status: 400 | 413 | 415; readonly message: string }
> {
  const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
  if (!contentType.includes("application/json")) {
    return Promise.resolve({
      ok: false,
      status: 415,
      message: "Expected application/json content-type.",
    });
  }

  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_RETRY_BODY_BYTES) {
        settled = true;
        resolve({
          ok: false,
          status: 413,
          message: "Request body exceeds maximum allowed size.",
        });
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        const parsed: unknown = JSON.parse(text);
        resolve({ ok: true, value: parsed });
      } catch {
        resolve({
          ok: false,
          status: 400,
          message: "Request body must be valid JSON.",
        });
      }
    });

    req.on("error", () => {
      if (settled) return;
      settled = true;
      resolve({
        ok: false,
        status: 400,
        message: "Failed to read request body.",
      });
    });
  });
}

/**
 * Starts a dedicated, operator-only loopback control server (`127.0.0.1:0`) bound strictly to a
 * single running `LiveExamGenerationController` instance and authenticated by a per-process
 * 256-bit CSPRNG token stored only in `<dataDir>/exam-settlement-admin.json` (`0o600`).
 *
 * Security invariants:
 * - Separate from the browser-facing Hono server (`app.ts`).
 * - Rejects any browser-originated headers (`Origin`, `Referer`, `Cookie`, `Sec-Fetch-*`) and
 *   CORS preflights (`OPTIONS`).
 * - Requires exact loopback `Host`, `X-PaperForge-Admin-Intent: exam-settlement-recovery`, and
 *   constant-time `Authorization: Bearer <token>`.
 * - Accepts zero caller-supplied usage measurements or settlement amounts (`z.strictObject({ attemptId })`).
 */
export async function startExamSettlementAdminServer(options: {
  readonly dataDirPath: string;
  readonly controller: LiveExamGenerationController;
  readonly now?: () => Date;
}): Promise<ExamSettlementAdminServerHandle> {
  const now = options.now ?? (() => new Date());
  assertPhysicalDirectory(options.dataDirPath);
  const descriptorPath = path.join(options.dataDirPath, EXAM_SETTLEMENT_ADMIN_DESCRIPTOR_FILE);
  const token = randomBytes(32).toString("hex");
  let boundPort = 0;

  const server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });

  async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method === "OPTIONS") {
      sendJson(res, 403, { error: "Browser preflight requests are refused." });
      return;
    }

    for (const headerName of BROWSER_FORBIDDEN_HEADERS) {
      if (req.headers[headerName] !== undefined) {
        sendJson(res, 403, {
          error: "Browser-originated requests are not permitted on the operator control channel.",
        });
        return;
      }
    }

    const expectedHost = `127.0.0.1:${boundPort}`;
    if (req.headers.host !== expectedHost) {
      sendJson(res, 403, { error: "Invalid Host header for operator control channel." });
      return;
    }

    const intent = req.headers[EXAM_SETTLEMENT_ADMIN_INTENT_HEADER];
    if (intent !== EXAM_SETTLEMENT_ADMIN_INTENT_VALUE) {
      sendJson(res, 403, { error: "Missing or invalid operator control intent header." });
      return;
    }

    const authHeader = req.headers.authorization;
    const prefix = "Bearer ";
    if (
      typeof authHeader !== "string" ||
      !authHeader.startsWith(prefix) ||
      !timingSafeMatches(authHeader.slice(prefix.length), token)
    ) {
      sendJson(res, 401, { error: "Unauthorized operator control request." });
      return;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url ?? "/", `http://${expectedHost}`);
    } catch {
      sendJson(res, 400, { error: "Invalid request URL." });
      return;
    }

    const pathname = parsedUrl.pathname;

    if (req.method === "GET" && pathname === "/pending") {
      sendJson(res, 200, { pending: options.controller.listPendingSettlements() });
      return;
    }

    if (req.method === "GET" && pathname.startsWith("/pending/")) {
      const rawAttemptId = pathname.slice("/pending/".length);
      const parsedId = UuidV4ParamSchema.safeParse(rawAttemptId);
      if (!parsedId.success) {
        sendJson(res, 400, { error: "attemptId must be a valid UUIDv4." });
        return;
      }
      sendJson(res, 200, {
        summary: options.controller.getPendingSettlementSummary(parsedId.data),
      });
      return;
    }

    if (req.method === "POST" && pathname === "/retry") {
      const bodyResult = await readBoundedJsonBody(req);
      if (!bodyResult.ok) {
        sendJson(res, bodyResult.status, { error: bodyResult.message });
        return;
      }
      const parsedBody = RetrySettlementRequestSchema.safeParse(bodyResult.value);
      if (!parsedBody.success) {
        sendJson(res, 400, {
          error:
            "Request body must contain only { attemptId } (UUIDv4); caller-supplied usage measurements or extra fields are refused.",
        });
        return;
      }

      const result = options.controller.retryPendingSettlement(parsedBody.data.attemptId);
      if (result.ok) {
        sendJson(res, 200, { result });
        return;
      }
      const status =
        result.reason === "SETTLEMENT_PERSISTENCE_FAILED"
          ? 503
          : result.reason === "UNAUTHORIZED_OWNER"
            ? 403
            : 409;
      sendJson(res, status, { result });
      return;
    }

    sendJson(res, 404, { error: "Unknown operator control operation." });
  }

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(0, "127.0.0.1");
  });

  const address = server.address() as AddressInfo | null;
  if (!address || typeof address.port !== "number" || address.port <= 0) {
    server.close();
    throw new Error("Operator admin control server failed to bind an ephemeral loopback port.");
  }
  boundPort = address.port;

  const descriptor: ExamSettlementAdminDescriptor = {
    version: 1,
    pid: process.pid,
    host: "127.0.0.1",
    port: boundPort,
    token,
    startedAt: now().toISOString(),
  };

  try {
    writeDescriptorAtomically(descriptorPath, descriptor);
  } catch (error) {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    throw error;
  }

  let closed = false;
  return {
    descriptorPath,
    descriptor,
    async close(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;
      removeOwnedDescriptorSafely(descriptorPath, descriptor.pid, descriptor.token);
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
