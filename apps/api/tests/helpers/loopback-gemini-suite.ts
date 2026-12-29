import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach } from "vitest";
import { openLocalPersistence as openRawLocalPersistence } from "../../src/infrastructure/database/index.js";

export type TestStore = ReturnType<typeof openRawLocalPersistence>;

export interface CapturedLoopbackRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: Record<string, unknown>;
}

interface LoopbackReply {
  readonly status: number;
  readonly body: unknown;
}

export type LoopbackHandler = (
  req: CapturedLoopbackRequest,
  attemptNumber: number,
) => Promise<LoopbackReply> | LoopbackReply;

// Call once at the top of a suite. Everything opened through the returned functions is
// released after each test: held replies, idle waiters, servers, databases, stores, then roots.
export function createLoopbackGeminiSuite(options: {
  readonly rootPrefix: string;
  readonly dataDir?: string;
}) {
  const tempRoots: string[] = [];
  const openServers = new Set<http.Server>();
  const openStores = new Set<TestStore>();
  const openRawDbs = new Set<DatabaseSync>();
  const pendingReleases: (() => void)[] = [];
  const pendingIdleWaiters: (() => Promise<void>)[] = [];

  function createWorkspaceRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), options.rootPrefix));
    tempRoots.push(root);
    return root;
  }

  function openLocalPersistence(root: string): TestStore {
    const store = openRawLocalPersistence(root, options.dataDir);
    openStores.add(store);
    let closed = false;
    const originalClose = store.close.bind(store);
    return {
      ...store,
      close() {
        if (closed) return;
        closed = true;
        openStores.delete(store);
        originalClose();
      },
    };
  }

  function openTrackedDatabaseSync(
    ...args: ConstructorParameters<typeof DatabaseSync>
  ): DatabaseSync {
    const db = new DatabaseSync(...args);
    openRawDbs.add(db);
    return db;
  }

  function closeTrackedDatabaseSync(db: DatabaseSync): void {
    if (!openRawDbs.has(db)) return;
    openRawDbs.delete(db);
    try {
      db.close();
    } catch {
      // Already closed.
    }
  }

  async function closeHttpServer(server: http.Server): Promise<void> {
    if (!openServers.has(server)) return;
    openServers.delete(server);
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  async function listenOnLoopback(server: http.Server) {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    openServers.add(server);
    const address = server.address() as AddressInfo;
    return {
      baseUrl: `http://127.0.0.1:${address.port}`,
      close: () => closeHttpServer(server),
    };
  }

  async function startLoopbackGeminiServer(handler: LoopbackHandler) {
    const captured: CapturedLoopbackRequest[] = [];
    const arrivalWaiters: { readonly targetCount: number; readonly resolve: () => void }[] = [];
    const notifyArrival = () => {
      for (let i = arrivalWaiters.length - 1; i >= 0; i -= 1) {
        if (captured.length >= arrivalWaiters[i]!.targetCount) {
          const waiter = arrivalWaiters.splice(i, 1)[0]!;
          waiter.resolve();
        }
      }
    };
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        const entry: CapturedLoopbackRequest = {
          method: req.method ?? "GET",
          url: req.url ?? "",
          headers: req.headers,
          body: rawBody.length > 0 ? (JSON.parse(rawBody) as Record<string, unknown>) : {},
        };
        captured.push(entry);
        notifyArrival();
        Promise.resolve(handler(entry, captured.length))
          .then((reply) => {
            if (res.writableEnded || res.destroyed) return;
            res.statusCode = reply.status;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(reply.body));
          })
          .catch(() => {
            if (res.writableEnded || res.destroyed) return;
            res.statusCode = 500;
            res.end(JSON.stringify({ error: { message: "loopback failure" } }));
          });
      });
    });

    const { baseUrl, close } = await listenOnLoopback(server);
    return {
      baseUrl,
      captured,
      waitForRequest(count = 1, timeoutMs = 5_000): Promise<void> {
        if (captured.length >= count) {
          return Promise.resolve();
        }
        return new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            const idx = arrivalWaiters.findIndex((w) => w.resolve === onArrive);
            if (idx >= 0) arrivalWaiters.splice(idx, 1);
            reject(
              new Error(
                `Timed out after ${timeoutMs}ms waiting for loopback request #${count} (observed ${captured.length}).`,
              ),
            );
          }, timeoutMs);
          const onArrive = () => {
            clearTimeout(timer);
            resolve();
          };
          arrivalWaiters.push({ targetCount: count, resolve: onArrive });
        });
      },
      close,
    };
  }

  afterEach(async () => {
    while (pendingReleases.length > 0) {
      const release = pendingReleases.pop()!;
      try {
        release();
      } catch {
        // Ignore already-settled release callbacks.
      }
    }
    while (pendingIdleWaiters.length > 0) {
      const waitIdle = pendingIdleWaiters.pop()!;
      await Promise.race([
        waitIdle().catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
      ]);
    }
    for (const server of [...openServers]) {
      await closeHttpServer(server);
    }
    for (const db of [...openRawDbs]) {
      closeTrackedDatabaseSync(db);
    }
    for (const store of [...openStores]) {
      openStores.delete(store);
      try {
        store.close();
      } catch {
        // Ignore already-closed store handles.
      }
    }
    while (tempRoots.length > 0) {
      const root = tempRoots.pop()!;
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  return {
    createWorkspaceRoot,
    openLocalPersistence,
    openTrackedDatabaseSync,
    closeTrackedDatabaseSync,
    listenOnLoopback,
    startLoopbackGeminiServer,
    pendingReleases,
    pendingIdleWaiters,
  };
}
