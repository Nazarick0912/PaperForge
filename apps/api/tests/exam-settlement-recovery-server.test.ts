import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FinishReason } from "@google/genai";
import {
  EXAM_GENERATION_INTENT_VALUE,
  EXAM_INTENT_HEADER,
  ExamBlueprintCandidateSchema,
  ExamGenerationCapabilitiesResponseSchema,
  GenerateExamAssessmentResponseSchema,
  SourceDocumentSchema,
  type SourceDocument,
  type SourceReference,
} from "@paperforge/shared";
import { afterEach, describe, expect, it } from "vitest";
import { openLocalPersistence } from "../src/infrastructure/database/index.js";
import { createExamBlueprintLifecycleService } from "../src/modules/exam/blueprint-lifecycle.js";
import {
  EXAM_SETTLEMENT_ADMIN_DESCRIPTOR_FILE,
  EXAM_SETTLEMENT_ADMIN_INTENT_HEADER,
  EXAM_SETTLEMENT_ADMIN_INTENT_VALUE,
  type ExamSettlementAdminDescriptor,
} from "../src/modules/exam/settlement-admin.js";
import {
  GEMINI_4_HYDROGEN_MODEL_ID,
  createSingleUseHydrogenExamPilotAuthorization,
} from "../src/services/index.js";

const API_PACKAGE_DIR = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const API_INDEX_URL = pathToFileURL(path.join(API_PACKAGE_DIR, "src", "index.ts")).href;
const RECOVERY_CLI_PATH = path.join(API_PACKAGE_DIR, "scripts", "exam-settlement-recovery.mjs");
const TSX_LOADER_URL = import.meta.resolve("tsx");
const SYNTHETIC_API_KEY = "AIzaSySyntheticPf064cR2LauncherOnlyKey001";
const TEST_ADMIN_EMAIL = "settlement-launcher@example.test";
const TEST_ADMIN_PASSWORD = "Synthetic-Settlement-Launcher!";
const FIXED_NOW_ISO = "2026-12-22T09:00:00.000Z";

const LAUNCHER_READY_TIMEOUT_MS = 45_000;
const SINGLE_SERVER_TEST_TIMEOUT_MS = 60_000;
const MULTI_SERVER_TEST_TIMEOUT_MS = 90_000;

const tempRoots: string[] = [];
const openServers = new Set<http.Server>();
const spawnedChildren = new Set<ReturnType<typeof spawn>>();

async function signInToStandardServer(baseUrl: string) {
  const response = await fetch(baseUrl + "/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({ email: TEST_ADMIN_EMAIL, password: TEST_ADMIN_PASSWORD }),
  });
  expect(response.status).toBe(200);
  await response.json();
  const cookie = response.headers.get("set-cookie")?.split(";", 1)[0];
  if (!cookie?.startsWith("pf_session=")) throw new Error("Expected a PaperForge session cookie");
  return (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("Cookie", cookie);
    return fetch(url, { ...init, headers });
  };
}

let windowsUserSid: string | undefined;
function makePrivateWindowsDirectory(directory: string) {
  windowsUserSid ??= inspectWindowsAclForTest(directory).currentUserSid;
  execFileSync(
    "icacls",
    [
      directory,
      "/inheritance:r",
      "/grant:r",
      `*${windowsUserSid}:(OI)(CI)(F)`,
      "*S-1-5-18:(OI)(CI)(F)",
      "*S-1-5-32-544:(OI)(CI)(F)",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  return windowsUserSid;
}

function createTempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "paperforge-pf064cr2-launcher-"));
  tempRoots.push(root);
  // Both .data and its children must start private, regardless of the host TEMP ACL.
  if (process.platform === "win32") makePrivateWindowsDirectory(root);
  return root;
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const addr = probe.address() as AddressInfo;
      probe.close((closeErr) => {
        if (closeErr) reject(closeErr);
        else resolve(addr.port);
      });
    });
  });
}

async function startLoopbackGeminiServer(): Promise<{
  readonly baseUrl: string;
  readonly captured: { readonly method: string; readonly url: string }[];
  readonly close: () => Promise<void>;
}> {
  const captured: { readonly method: string; readonly url: string }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      captured.push({ method: req.method ?? "GET", url: req.url ?? "" });
      const payload = {
        leaves: [
          {
            slot: "q1",
            question: "Explain how round-robin scheduling allocates fixed CPU time quanta.",
            modelAnswer:
              "Round-robin cycles runnable processes through a FIFO ready queue with a fixed time quantum.",
            markingGuidance: "Award 5 marks for FIFO cycling and 5 marks for quantum preemption.",
            criteria: [
              { description: "FIFO cyclic ready queue", marksHundredths: 500 },
              { description: "Fixed time quantum preemption", marksHundredths: 500 },
            ],
            citations: ["e1"],
          },
        ],
      };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          modelVersion: "gemini-4-hydrogen-2026-12",
          candidates: [
            {
              index: 0,
              finishReason: FinishReason.STOP,
              content: { role: "model", parts: [{ text: JSON.stringify(payload) }] },
            },
          ],
          usageMetadata: {
            promptTokenCount: 1_600,
            cachedContentTokenCount: 0,
            candidatesTokenCount: 600,
            thoughtsTokenCount: 200,
            totalTokenCount: 2_400,
            promptTokensDetails: [{ modality: "TEXT", tokenCount: 1_600 }],
            candidatesTokensDetails: [{ modality: "TEXT", tokenCount: 600 }],
          },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  openServers.add(server);
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    captured,
    async close() {
      if (!openServers.has(server)) return;
      openServers.delete(server);
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

function seedDisposableWorkspace(repoRoot: string, dataDir: string) {
  const store = openLocalPersistence(repoRoot, dataDir);
  try {
    const pastPaper: SourceDocument = SourceDocumentSchema.parse({
      id: randomUUID(),
      fileName: "past-os-exam.pdf",
      format: "pdf",
      status: "ready",
      segments: [
        {
          id: randomUUID(),
          text: "SECTION A — Q1 (10 marks): Explain CPU scheduling.",
          locator: { kind: "pdf-page", pageNumber: 1 },
        },
      ],
      warnings: [],
    });
    const lecture: SourceDocument = SourceDocumentSchema.parse({
      id: randomUUID(),
      fileName: "week-03-scheduling.pdf",
      format: "pdf",
      status: "ready",
      segments: [
        {
          id: randomUUID(),
          text: "Round-robin CPU scheduling assigns a fixed time quantum to each process in a cyclic FIFO ready queue.",
          locator: { kind: "pdf-page", pageNumber: 1 },
        },
      ],
      warnings: [],
    });
    store.repositories.sources.save(pastPaper);
    store.repositories.sources.save(lecture);

    const draftId = randomUUID();
    const secId = randomUUID();
    const slotId = randomUUID();
    const candidate = ExamBlueprintCandidateSchema.parse({
      id: draftId,
      title: "Operating Systems Live Launcher Test",
      targetDifficulty: "medium",
      structuralSourceReferences: [{ documentId: pastPaper.id }],
      extractionIssues: [],
      sections: [
        {
          id: secId,
          title: "Section A: Scheduling",
          instructions: "Answer Question 1.",
          answeringPolicy: { mode: "all" },
          items: [
            {
              id: slotId,
              kind: "question",
              marksHundredths: 1000,
              cognitiveLevel: "understand",
              difficulty: "medium",
              guidance: "Round-robin scheduling.",
            },
          ],
        },
      ],
    });
    store.repositories.examBlueprintLifecycle.createDraft({
      id: draftId,
      sourceDocumentId: pastPaper.id,
      extractionMode: "offline",
      originalCandidate: candidate,
      workingDraft: {
        id: draftId,
        title: "Operating Systems Live Launcher Test",
        targetDifficulty: "medium",
        structuralSourceReferences: [{ documentId: pastPaper.id }],
        sections: [
          {
            id: secId,
            title: "Section A: Scheduling",
            instructions: "Answer Question 1.",
            policyMode: "all",
            rawRequiredCount: "",
            items: [
              {
                id: slotId,
                kind: "question",
                rawMarks: "10",
                cognitiveLevel: "understand",
                difficulty: "medium",
                guidance: "Round-robin scheduling.",
              },
            ],
          },
        ],
      },
      reviewDecisions: [],
      nowIso: FIXED_NOW_ISO,
    });
    const lifecycle = createExamBlueprintLifecycleService({
      sources: store.repositories.sources,
      lifecycle: store.repositories.examBlueprintLifecycle,
    });
    const confirmOutcome = lifecycle.confirmDraft({
      draftId,
      expectedRevision: 1,
    });
    const confirmed = store.repositories.examBlueprintLifecycle.getConfirmation(
      confirmOutcome.confirmation.blueprintId,
    )!;

    const instructionalReferences: readonly SourceReference[] = [{ documentId: lecture.id }];
    const auth1 = createSingleUseHydrogenExamPilotAuthorization({
      purpose: "pf-06.4c-r2-launcher-auth-1",
      syntheticInstructionalMaterialConfirmed: true,
      blueprint: confirmed.blueprint,
      instructionalReferences,
      sources: store.repositories.sources,
    });
    const auth2 = createSingleUseHydrogenExamPilotAuthorization({
      purpose: "pf-06.4c-r2-launcher-auth-2",
      syntheticInstructionalMaterialConfirmed: true,
      blueprint: confirmed.blueprint,
      instructionalReferences,
      sources: store.repositories.sources,
    });

    const authFilePath = path.join(repoRoot, "exam-authorizations.json");
    writeFileSync(authFilePath, JSON.stringify({ authorizations: [auth1, auth2] }, null, 2));

    return {
      confirmed,
      lecture,
      instructionalReferences,
      auth1,
      auth2,
      authFilePath,
      dbPath: path.join(repoRoot, dataDir, "paperforge.sqlite"),
      descriptorPath: path.join(repoRoot, dataDir, EXAM_SETTLEMENT_ADMIN_DESCRIPTOR_FILE),
    };
  } finally {
    store.close();
  }
}

interface RunningStandardServer {
  readonly port: number;
  readonly baseUrl: string;
  readonly pid: number;
  stop(): Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>;
}

async function spawnStandardLauncherServer(params: {
  readonly repoRoot: string;
  readonly dataDir: string;
  readonly port: number;
  readonly liveEnabled: boolean;
  readonly authFilePath?: string;
  readonly loopbackBaseUrl?: string;
  readonly envOverrides?: Record<string, string>;
}): Promise<RunningStandardServer> {
  const token = randomUUID();
  const launcherCode = `
    import { startServer } from ${JSON.stringify(API_INDEX_URL)};
    startServer({
      repoRoot: ${JSON.stringify(params.repoRoot)},
      ${
        params.loopbackBaseUrl !== undefined
          ? `liveExamGenerationTestOverrides: {
        testEndpointBaseUrl: ${JSON.stringify(params.loopbackBaseUrl)},
        now: () => new Date(${JSON.stringify(FIXED_NOW_ISO)}),
      },`
          : ""
      }
    });
  `;

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "test",
    PAPERFORGE_ADMIN_EMAIL: TEST_ADMIN_EMAIL,
    PAPERFORGE_ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
    HOST: "127.0.0.1",
    PORT: String(params.port),
    DATA_DIR: params.dataDir,
    PAPERFORGE_DEV_INSTANCE_TOKEN: token,
    PAPERFORGE_VISION_MODE: "native-only",
    PAPERFORGE_GEMINI_LIVE_ENABLED: "false",
    PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "",
    PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED: "false",
    PAPERFORGE_BLUEPRINT_AUTHORIZATION_FILE: "",
    AI_PROVIDER: params.liveEnabled ? "gemini" : "mock",
    PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: params.liveEnabled ? "true" : "false",
    PAPERFORGE_EXAM_GEMINI_MODEL: GEMINI_4_HYDROGEN_MODEL_ID,
    GEMINI_API_KEY: params.liveEnabled ? SYNTHETIC_API_KEY : "",
    PAPERFORGE_AI_USD_TO_MYR: "4.50",
    PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
    PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "8000000",
    PAPERFORGE_EXAM_AUTHORIZATION_FILE: params.authFilePath ?? "",
    ...(params.envOverrides ?? {}),
  };

  const child = spawn(
    process.execPath,
    ["--import", TSX_LOADER_URL, "--input-type=module", "-e", launcherCode],
    {
      cwd: API_PACKAGE_DIR,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  spawnedChildren.add(child);

  let stderr = "";
  let stdout = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });

  const ready = await new Promise<{ readonly port: number; readonly pid: number }>(
    (resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `Timed out waiting for standard server readiness.\nstdout:\n${stdout}\nstderr:\n${stderr}`,
          ),
        );
      }, LAUNCHER_READY_TIMEOUT_MS);

      child.on("message", (msg: unknown) => {
        if (
          typeof msg === "object" &&
          msg !== null &&
          "type" in msg &&
          msg.type === "paperforge:ready" &&
          "token" in msg &&
          msg.token === token &&
          "port" in msg &&
          typeof msg.port === "number" &&
          "pid" in msg &&
          typeof msg.pid === "number"
        ) {
          clearTimeout(timer);
          resolve({ port: msg.port, pid: msg.pid });
        }
      });

      child.once("close", (code, signal) => {
        clearTimeout(timer);
        reject(
          new Error(
            `Standard server exited before readiness (code=${String(code)}, signal=${String(signal)}).\nstdout:\n${stdout}\nstderr:\n${stderr}`,
          ),
        );
      });
    },
  );

  return {
    port: ready.port,
    baseUrl: `http://127.0.0.1:${ready.port}`,
    pid: ready.pid,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) {
        spawnedChildren.delete(child);
        return { code: child.exitCode, signal: child.signalCode };
      }
      const exitPromise = new Promise<{
        readonly code: number | null;
        readonly signal: NodeJS.Signals | null;
      }>((resolve) => {
        child.once("exit", (code, signal) => {
          spawnedChildren.delete(child);
          resolve({ code, signal });
        });
      });
      if (child.connected) {
        child.send({ type: "paperforge:shutdown", signal: "SIGTERM" });
      } else {
        child.kill("SIGTERM");
      }
      return exitPromise;
    },
  };
}

function runRecoveryCli(args: readonly string[]) {
  const result = spawnSync(process.execPath, [RECOVERY_CLI_PATH, ...args], {
    cwd: API_PACKAGE_DIR,
    encoding: "utf8",
    timeout: 15_000,
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    json:
      result.stdout.trim().length > 0
        ? (JSON.parse(result.stdout) as Record<string, unknown>)
        : null,
  };
}

interface SpawnAttemptResult {
  readonly started: boolean;
  readonly server?: RunningStandardServer;
  readonly exitCode?: number | null;
  readonly stderr: string;
}

async function trySpawnStandardLauncherServer(params: {
  readonly repoRoot: string;
  readonly dataDir: string;
  readonly port: number;
  readonly liveEnabled: boolean;
  readonly authFilePath?: string;
  readonly loopbackBaseUrl?: string;
  readonly envOverrides?: Record<string, string>;
}): Promise<SpawnAttemptResult> {
  const token = randomUUID();
  const launcherCode = `
    import { startServer } from ${JSON.stringify(API_INDEX_URL)};
    startServer({
      repoRoot: ${JSON.stringify(params.repoRoot)},
      ${
        params.loopbackBaseUrl !== undefined
          ? `liveExamGenerationTestOverrides: {
        testEndpointBaseUrl: ${JSON.stringify(params.loopbackBaseUrl)},
        now: () => new Date(${JSON.stringify(FIXED_NOW_ISO)}),
      },`
          : ""
      }
    });
  `;

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "test",
    PAPERFORGE_ADMIN_EMAIL: TEST_ADMIN_EMAIL,
    PAPERFORGE_ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
    HOST: "127.0.0.1",
    PORT: String(params.port),
    DATA_DIR: params.dataDir,
    PAPERFORGE_DEV_INSTANCE_TOKEN: token,
    PAPERFORGE_VISION_MODE: "native-only",
    PAPERFORGE_GEMINI_LIVE_ENABLED: "false",
    PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR: "",
    PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED: "false",
    PAPERFORGE_BLUEPRINT_AUTHORIZATION_FILE: "",
    AI_PROVIDER: params.liveEnabled ? "gemini" : "mock",
    PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED: params.liveEnabled ? "true" : "false",
    PAPERFORGE_EXAM_GEMINI_MODEL: GEMINI_4_HYDROGEN_MODEL_ID,
    GEMINI_API_KEY: params.liveEnabled ? SYNTHETIC_API_KEY : "",
    PAPERFORGE_AI_USD_TO_MYR: "4.50",
    PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR: "25000000",
    PAPERFORGE_EXAM_RUN_CAP_MICROMYR: "8000000",
    PAPERFORGE_EXAM_AUTHORIZATION_FILE: params.authFilePath ?? "",
    ...(params.envOverrides ?? {}),
  };

  const child = spawn(
    process.execPath,
    ["--import", TSX_LOADER_URL, "--input-type=module", "-e", launcherCode],
    {
      cwd: API_PACKAGE_DIR,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  spawnedChildren.add(child);

  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });

  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) {
      spawnedChildren.delete(child);
      return { code: child.exitCode, signal: child.signalCode };
    }
    const exitPromise = new Promise<{
      readonly code: number | null;
      readonly signal: NodeJS.Signals | null;
    }>((resolve) => {
      child.once("exit", (code, signal) => {
        spawnedChildren.delete(child);
        resolve({ code, signal });
      });
    });
    if (child.connected) {
      child.send({ type: "paperforge:shutdown", signal: "SIGTERM" });
    } else {
      child.kill("SIGTERM");
    }
    return exitPromise;
  };

  return new Promise<SpawnAttemptResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for launcher startup attempt.\nstderr:\n${stderr}`));
    }, LAUNCHER_READY_TIMEOUT_MS);

    child.on("message", (msg: unknown) => {
      if (
        typeof msg === "object" &&
        msg !== null &&
        "type" in msg &&
        msg.type === "paperforge:ready" &&
        "token" in msg &&
        msg.token === token &&
        "port" in msg &&
        typeof msg.port === "number" &&
        "pid" in msg &&
        typeof msg.pid === "number"
      ) {
        clearTimeout(timer);
        resolve({
          started: true,
          stderr,
          server: {
            port: msg.port,
            baseUrl: `http://127.0.0.1:${msg.port}`,
            pid: msg.pid,
            stop,
          },
        });
      }
    });

    // The error diagnostic can still be in the stderr pipe at exit.
    child.once("close", (code) => {
      clearTimeout(timer);
      spawnedChildren.delete(child);
      resolve({
        started: false,
        exitCode: code,
        stderr: stderr.trim(),
      });
    });
  });
}

function inspectWindowsAclForTest(targetPath: string): {
  readonly currentUserSid: string;
  readonly ownerSid: string;
  readonly protected: boolean;
  readonly rules: readonly {
    readonly sid: string;
    readonly type: string;
    readonly rights: number;
    readonly inherited: boolean;
  }[];
} {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$PSModuleAutoLoadingPreference = 'None'",
    "$p = $env:PF_TEST_ACL_PATH",
    "$cur = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    "$acl = if ([System.IO.Directory]::Exists($p)) { [System.IO.Directory]::GetAccessControl($p) } else { [System.IO.File]::GetAccessControl($p) }",
    "$owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value",
    "$prot = if ($acl.AreAccessRulesProtected) { '1' } else { '0' }",
    '[System.Console]::WriteLine("CUR|$cur")',
    '[System.Console]::WriteLine("OWNER|$owner|$prot")',
    "foreach ($r in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {",
    "  $inh = if ($r.IsInherited) { '1' } else { '0' }",
    '  [System.Console]::WriteLine("ACE|$($r.IdentityReference.Value)|$($r.AccessControlType)|$([int]$r.FileSystemRights)|$inh")',
    "}",
  ].join("\n");
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
  const nativePsModulePath = path.join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "Modules",
  );
  const psExe = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const out = execFileSync(
    existsSync(psExe) ? psExe : "powershell.exe",
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-InputFormat",
      "None",
      "-OutputFormat",
      "Text",
      "-Command",
      script,
    ],
    {
      env: { ...process.env, PSModulePath: nativePsModulePath, PF_TEST_ACL_PATH: targetPath },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
      windowsHide: true,
    },
  );
  let currentUserSid = "";
  let ownerSid = "";
  let isProtected = false;
  const rules: { sid: string; type: string; rights: number; inherited: boolean }[] = [];
  for (const line of out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)) {
    const parts = line.split("|");
    if (parts[0] === "CUR") currentUserSid = parts[1]!;
    else if (parts[0] === "OWNER") {
      ownerSid = parts[1]!;
      isProtected = parts[2] === "1";
    } else if (parts[0] === "ACE") {
      rules.push({
        sid: parts[1]!,
        type: parts[2]!,
        rights: Number.parseInt(parts[3]!, 10) >>> 0,
        inherited: parts[4] === "1",
      });
    }
  }
  return { currentUserSid, ownerSid, protected: isProtected, rules };
}

afterEach(async () => {
  for (const child of [...spawnedChildren]) {
    spawnedChildren.delete(child);
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // Ignore already-exited child.
          }
        }, 3_000);
        child.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        if (child.connected) {
          try {
            child.send({ type: "paperforge:shutdown", signal: "SIGTERM" });
          } catch {
            child.kill("SIGTERM");
          }
        } else {
          child.kill("SIGTERM");
        }
      });
    }
  }
  for (const server of [...openServers]) {
    openServers.delete(server);
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
  while (tempRoots.length > 0) {
    const root = tempRoots.pop()!;
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("PF-06.4C-R2 — Operator-only live exam settlement recovery on standard running server", () => {
  it(
    "recovers a failed final measured settlement against the already-running standard server via the documented operator CLI without restarting, enforces strict operator-only auth, and releases exclusion cleanly",
    async () => {
      const repoRoot = createTempRoot();
      const dataDir = ".data/launcher-recovery";
      const seeded = seedDisposableWorkspace(repoRoot, dataDir);
      const loopback = await startLoopbackGeminiServer();
      const port = await allocateFreePort();

      const running = await spawnStandardLauncherServer({
        repoRoot,
        dataDir,
        port,
        liveEnabled: true,
        authFilePath: seeded.authFilePath,
        loopbackBaseUrl: loopback.baseUrl,
      });

      try {
        // Admin descriptor is written privately inside .data/ and never exposed on main HTTP app
        expect(existsSync(seeded.descriptorPath)).toBe(true);
        const descriptor = JSON.parse(
          readFileSync(seeded.descriptorPath, "utf8"),
        ) as ExamSettlementAdminDescriptor;
        expect(descriptor.pid).toBe(running.pid);
        expect(descriptor.host).toBe("127.0.0.1");
        expect(descriptor.port).toBeGreaterThan(0);
        expect(descriptor.port).not.toBe(running.port);

        // Browser-facing server exposes ZERO administrative settlement routes
        const signedFetch = await signInToStandardServer(running.baseUrl);
        const mainAppAdminRes = await signedFetch(
          `${running.baseUrl}/api/v1/exams/generation/retry-settlement`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE,
            },
            body: JSON.stringify({ attemptId: randomUUID() }),
          },
        );
        expect(mainAppAdminRes.status).toBe(404);

        // Admin control server refuses unauthorized and browser-originated requests
        const adminBase = `http://${descriptor.host}:${descriptor.port}`;
        const missingAuthRes = await fetch(`${adminBase}/pending`, {
          headers: { [EXAM_SETTLEMENT_ADMIN_INTENT_HEADER]: EXAM_SETTLEMENT_ADMIN_INTENT_VALUE },
        });
        expect(missingAuthRes.status).toBe(401);

        const wrongTokenRes = await fetch(`${adminBase}/pending`, {
          headers: {
            authorization:
              "Bearer 0000000000000000000000000000000000000000000000000000000000000000",
            [EXAM_SETTLEMENT_ADMIN_INTENT_HEADER]: EXAM_SETTLEMENT_ADMIN_INTENT_VALUE,
          },
        });
        expect(wrongTokenRes.status).toBe(401);

        const missingIntentRes = await fetch(`${adminBase}/pending`, {
          headers: { authorization: `Bearer ${descriptor.token}` },
        });
        expect(missingIntentRes.status).toBe(403);

        const browserOriginRes = await fetch(`${adminBase}/pending`, {
          headers: {
            authorization: `Bearer ${descriptor.token}`,
            [EXAM_SETTLEMENT_ADMIN_INTENT_HEADER]: EXAM_SETTLEMENT_ADMIN_INTENT_VALUE,
            origin: running.baseUrl,
          },
        });
        expect(browserOriginRes.status).toBe(403);

        const browserSecFetchRes = await fetch(`${adminBase}/pending`, {
          headers: {
            authorization: `Bearer ${descriptor.token}`,
            [EXAM_SETTLEMENT_ADMIN_INTENT_HEADER]: EXAM_SETTLEMENT_ADMIN_INTENT_VALUE,
            "sec-fetch-site": "same-origin",
          },
        });
        expect(browserSecFetchRes.status).toBe(403);

        const preflightRes = await fetch(`${adminBase}/retry`, { method: "OPTIONS" });
        expect(preflightRes.status).toBe(403);

        // Refuses caller-supplied usage measurements or settlement amounts
        const forgedMeasurementRes = await fetch(`${adminBase}/retry`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${descriptor.token}`,
            [EXAM_SETTLEMENT_ADMIN_INTENT_HEADER]: EXAM_SETTLEMENT_ADMIN_INTENT_VALUE,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            attemptId: randomUUID(),
            measuredMicroMyr: 1,
            totalTokenCount: 1,
          }),
        });
        expect(forgedMeasurementRes.status).toBe(400);

        // 1. Temporarily block final measured settlement in SQLite via trigger
        const faultDb = new DatabaseSync(seeded.dbPath);
        try {
          faultDb.exec(`
          CREATE TRIGGER launcher_block_measured_settlement
          BEFORE UPDATE ON ai_usage_attempts
          WHEN NEW.accounting_state = 'measured'
          BEGIN
            SELECT RAISE(ABORT, 'simulated-launcher-settlement-failure');
          END;
        `);

          const failedGenRes = await signedFetch(`${running.baseUrl}/api/v1/exams/generate`, {
            method: "POST",
            headers: {
              origin: running.baseUrl,
              "content-type": "application/json",
              [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE,
            },
            body: JSON.stringify({
              blueprintId: seeded.confirmed.blueprintId,
              instructionalReferences: seeded.instructionalReferences,
              mode: "live-gemini",
              externalProviderAcknowledged: true,
              requestId: randomUUID(),
            }),
          });
          expect(failedGenRes.status).toBe(503);
          expect(loopback.captured).toHaveLength(1);

          // 2. Operator identifies the pending measured settlement using the documented CLI
          const listRes = runRecoveryCli(["list", "--repo-root", repoRoot, "--data-dir", dataDir]);
          expect(listRes.status).toBe(0);
          const pending = (listRes.json?.pending as Record<string, unknown>[]) ?? [];
          expect(pending).toHaveLength(1);
          const attemptId = String(pending[0]!.attemptId);
          const expectedMeasuredMicroMyr = Number(pending[0]!.measuredMicroMyr);
          expect(expectedMeasuredMicroMyr).toBeGreaterThan(0);
          expect(pending[0]!.persistedToSqlite).toBe(false);
          expect(pending[0]!.accountingState).toBe("measured");

          const getRes = runRecoveryCli([
            "get",
            attemptId,
            "--repo-root",
            repoRoot,
            "--data-dir",
            dataDir,
          ]);
          expect(getRes.status).toBe(0);
          expect(getRes.json?.summary).toEqual(pending[0]);

          // 3. Operator retries while SQLite fault remains -> exits 1, retains exact measurement, 0 SDK calls
          const faultedRetry = runRecoveryCli([
            "retry",
            attemptId,
            "--repo-root",
            repoRoot,
            "--data-dir",
            dataDir,
          ]);
          expect(faultedRetry.status).toBe(1);
          expect(
            (faultedRetry.json?.result as { ok: boolean; reason?: string } | undefined)?.reason,
          ).toBe("SETTLEMENT_PERSISTENCE_FAILED");
          expect(loopback.captured).toHaveLength(1);

          // Competing generation stays blocked while attempt is unresolved
          const blockedCaps = ExamGenerationCapabilitiesResponseSchema.parse(
            await (
              await signedFetch(
                `${running.baseUrl}/api/v1/exams/generation/capabilities?blueprintId=${seeded.confirmed.blueprintId}&ref=${seeded.lecture.id}`,
              )
            ).json(),
          );
          expect(blockedCaps.liveAvailable).toBe(false);
          expect(blockedCaps.unavailableCode).toBe("accounting-faulted");

          // 4. Remove the SQLite trigger and recover against the SAME already-running server (no restart!)
          faultDb.exec("DROP TRIGGER launcher_block_measured_settlement;");

          const recoveredRetry = runRecoveryCli([
            "retry",
            attemptId,
            "--repo-root",
            repoRoot,
            "--data-dir",
            dataDir,
          ]);
          expect(recoveredRetry.status).toBe(0);
          const recResult = recoveredRetry.json?.result as {
            ok: boolean;
            record: Record<string, unknown>;
          };
          expect(recResult.ok).toBe(true);
          expect(recResult.record.attemptId).toBe(attemptId);
          expect(recResult.record.accountingState).toBe("measured");
          expect(recResult.record.transportState).toBe("completed");
          expect(recResult.record.measuredMicroMyr).toBe(expectedMeasuredMicroMyr);
          expect(recResult.record.inputTokenCount).toBe(1_600);
          expect(recResult.record.outputTokenCount).toBe(600);
          expect(recResult.record.thinkingTokenCount).toBe(200);
          expect(recResult.record.totalTokenCount).toBe(2_400);
          expect(loopback.captured).toHaveLength(1);

          // 5. Repeat recovery idempotently -> exits 0 with identical committed record, 0 extra SDK calls
          const idempotentRetry = runRecoveryCli([
            "retry",
            attemptId,
            "--repo-root",
            repoRoot,
            "--data-dir",
            dataDir,
          ]);
          expect(idempotentRetry.status).toBe(0);
          expect(
            (idempotentRetry.json?.result as { ok: boolean; record: Record<string, unknown> })
              .record.measuredMicroMyr,
          ).toBe(expectedMeasuredMicroMyr);
          expect(loopback.captured).toHaveLength(1);

          const listAfter = runRecoveryCli([
            "list",
            "--repo-root",
            repoRoot,
            "--data-dir",
            dataDir,
          ]);
          expect(listAfter.status).toBe(0);
          expect(listAfter.json?.pending).toEqual([]);

          // Verify 0 retroactive assessments were created by the failed request or recovery
          const listExamsBeforeNext = await signedFetch(
            `${running.baseUrl}/api/v1/exams/assessments`,
          );
          expect(listExamsBeforeNext.status).toBe(200);
          expect(
            ((await listExamsBeforeNext.json()) as { assessments: unknown[] }).assessments,
          ).toHaveLength(0);

          // 6. Operation exclusion is released -> fresh authorized live generation (auth2) succeeds (201)
          const unblockedRes = await signedFetch(`${running.baseUrl}/api/v1/exams/generate`, {
            method: "POST",
            headers: {
              origin: running.baseUrl,
              "content-type": "application/json",
              [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE,
            },
            body: JSON.stringify({
              blueprintId: seeded.confirmed.blueprintId,
              instructionalReferences: seeded.instructionalReferences,
              mode: "live-gemini",
              externalProviderAcknowledged: true,
              requestId: randomUUID(),
            }),
          });
          expect(unblockedRes.status).toBe(201);
          const generated = GenerateExamAssessmentResponseSchema.parse(await unblockedRes.json());
          expect(generated.mode).toBe("live-gemini");
          expect(generated.summary.generationProvenance).toBe("live-gemini");
          expect(loopback.captured).toHaveLength(2);
        } finally {
          faultDb.close();
        }
      } finally {
        const stopResult = await running.stop();
        expect(stopResult.code).toBe(0);
      }

      // Graceful shutdown removed the private descriptor cleanly
      expect(existsSync(seeded.descriptorPath)).toBe(false);
    },
    SINGLE_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "preserves conservative process-loss semantics across server restart and omits the admin channel when live generation is disabled",
    async () => {
      const repoRoot = createTempRoot();
      const dataDir = ".data/launcher-process-loss";
      const seeded = seedDisposableWorkspace(repoRoot, dataDir);
      const loopback = await startLoopbackGeminiServer();

      // 1. Default-disabled server does NOT create an admin descriptor
      const disabledPort = await allocateFreePort();
      const disabledServer = await spawnStandardLauncherServer({
        repoRoot,
        dataDir,
        port: disabledPort,
        liveEnabled: false,
      });
      expect(existsSync(seeded.descriptorPath)).toBe(false);
      const disabledStop = await disabledServer.stop();
      expect(disabledStop.code).toBe(0);

      // 2. Live server #1 hits settlement write failure and exits before recovery (process loss)
      const port1 = await allocateFreePort();
      const server1 = await spawnStandardLauncherServer({
        repoRoot,
        dataDir,
        port: port1,
        liveEnabled: true,
        authFilePath: seeded.authFilePath,
        loopbackBaseUrl: loopback.baseUrl,
      });

      const faultDb = new DatabaseSync(seeded.dbPath);
      let lostAttemptId: string;
      try {
        faultDb.exec(`
        CREATE TRIGGER process_loss_block_settlement
        BEFORE UPDATE ON ai_usage_attempts
        WHEN NEW.accounting_state = 'measured'
        BEGIN
          SELECT RAISE(ABORT, 'simulated-pre-crash-settlement-failure');
        END;
      `);
        const signedFetch = await signInToStandardServer(server1.baseUrl);
        const res = await signedFetch(`${server1.baseUrl}/api/v1/exams/generate`, {
          method: "POST",
          headers: {
            origin: server1.baseUrl,
            "content-type": "application/json",
            [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE,
          },
          body: JSON.stringify({
            blueprintId: seeded.confirmed.blueprintId,
            instructionalReferences: seeded.instructionalReferences,
            mode: "live-gemini",
            externalProviderAcknowledged: true,
            requestId: randomUUID(),
          }),
        });
        expect(res.status).toBe(503);
        const list1 = runRecoveryCli(["list", "--repo-root", repoRoot, "--data-dir", dataDir]);
        expect(list1.status).toBe(0);
        lostAttemptId = String((list1.json?.pending as { attemptId: string }[])[0]!.attemptId);
        faultDb.exec("DROP TRIGGER process_loss_block_settlement;");
      } finally {
        faultDb.close();
        await server1.stop();
      }

      // Stopped server -> CLI fails cleanly with audited recovery guidance
      const cliWhileStopped = runRecoveryCli([
        "retry",
        lostAttemptId,
        "--repo-root",
        repoRoot,
        "--data-dir",
        dataDir,
      ]);
      expect(cliWhileStopped.status).toBe(1);
      expect(cliWhileStopped.stderr).toMatch(/recoverAbandonedActiveTransport/i);

      // 3. Restarted live server #2 has no retained payload -> refuses retry without dispatching
      const port2 = await allocateFreePort();
      const server2 = await spawnStandardLauncherServer({
        repoRoot,
        dataDir,
        port: port2,
        liveEnabled: true,
        authFilePath: seeded.authFilePath,
        loopbackBaseUrl: loopback.baseUrl,
      });
      try {
        const list2 = runRecoveryCli(["list", "--repo-root", repoRoot, "--data-dir", dataDir]);
        expect(list2.status).toBe(0);
        expect(list2.json?.pending).toEqual([]);

        const retryAfterRestart = runRecoveryCli([
          "retry",
          lostAttemptId,
          "--repo-root",
          repoRoot,
          "--data-dir",
          dataDir,
        ]);
        expect(retryAfterRestart.status).toBe(1);
        const result = retryAfterRestart.json?.result as {
          ok: boolean;
          reason: string;
          message: string;
        };
        expect(result.ok).toBe(false);
        expect(result.reason).toBe("CONFLICTING_SETTLEMENT");
        expect(result.message).toMatch(/recoverAbandonedActiveTransport/i);
        expect(loopback.captured).toHaveLength(1);
      } finally {
        await server2.stop();
      }
    },
    SINGLE_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "enforces exclusive recovery-channel ownership across concurrent and sequential conflicting launchers, keeps the first server recoverable, and handles uncertain vs confirmed-stale descriptors conservatively",
    async () => {
      const repoRoot = createTempRoot();
      const dataDir = ".data/exclusive-owner";
      const seeded = seedDisposableWorkspace(repoRoot, dataDir);
      const loopback = await startLoopbackGeminiServer();

      // 1. Concurrent startup race on two different ports sharing the same DATA_DIR:
      //    EXACTLY ONE wins ownership; the other exits non-zero without disturbing the winner.
      const [racePortA, racePortB] = await Promise.all([allocateFreePort(), allocateFreePort()]);
      const [raceA, raceB] = await Promise.all([
        trySpawnStandardLauncherServer({
          repoRoot,
          dataDir,
          port: racePortA,
          liveEnabled: true,
          authFilePath: seeded.authFilePath,
          loopbackBaseUrl: loopback.baseUrl,
        }),
        trySpawnStandardLauncherServer({
          repoRoot,
          dataDir,
          port: racePortB,
          liveEnabled: true,
          authFilePath: seeded.authFilePath,
          loopbackBaseUrl: loopback.baseUrl,
        }),
      ]);

      const winners = [raceA, raceB].filter((r) => r.started);
      const losers = [raceA, raceB].filter((r) => !r.started);
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);
      expect(losers[0]!.exitCode).toBe(1);

      const primary = winners[0]!.server!;
      try {
        const winnerDescBefore = JSON.parse(
          readFileSync(seeded.descriptorPath, "utf8"),
        ) as ExamSettlementAdminDescriptor;
        expect(winnerDescBefore.pid).toBe(primary.pid);

        // 2. Trigger a failed measured settlement on the primary running server
        const faultDb = new DatabaseSync(seeded.dbPath);
        try {
          faultDb.exec(`
          CREATE TRIGGER exclusive_owner_block_measured
          BEFORE UPDATE ON ai_usage_attempts
          WHEN NEW.accounting_state = 'measured'
          BEGIN
            SELECT RAISE(ABORT, 'simulated-exclusive-owner-fault');
          END;
        `);
          const signedFetch = await signInToStandardServer(primary.baseUrl);
          const failedRes = await signedFetch(`${primary.baseUrl}/api/v1/exams/generate`, {
            method: "POST",
            headers: {
              origin: primary.baseUrl,
              "content-type": "application/json",
              [EXAM_INTENT_HEADER]: EXAM_GENERATION_INTENT_VALUE,
            },
            body: JSON.stringify({
              blueprintId: seeded.confirmed.blueprintId,
              instructionalReferences: seeded.instructionalReferences,
              mode: "live-gemini",
              externalProviderAcknowledged: true,
              requestId: randomUUID(),
            }),
          });
          expect(failedRes.status).toBe(503);
          expect(loopback.captured).toHaveLength(1);

          // 3. Sequential conflicting second launcher on a new port with the SAME DATA_DIR:
          //    must fail before accepting any HTTP request and must NOT touch primary's descriptor.
          const conflictPort = await allocateFreePort();
          const conflictAttempt = await trySpawnStandardLauncherServer({
            repoRoot,
            dataDir,
            port: conflictPort,
            liveEnabled: true,
            authFilePath: seeded.authFilePath,
            loopbackBaseUrl: loopback.baseUrl,
          });
          expect(conflictAttempt.started).toBe(false);
          expect(conflictAttempt.exitCode).toBe(1);
          expect(conflictAttempt.stderr).toMatch(/already owns the settlement recovery channel/i);

          // Conflicting launcher never bound its HTTP port (cannot accept paid requests)
          await expect(fetch(`http://127.0.0.1:${conflictPort}/api/v1/health`)).rejects.toThrow();

          // Primary descriptor is untouched and primary's pending settlement remains recoverable!
          const winnerDescAfter = JSON.parse(
            readFileSync(seeded.descriptorPath, "utf8"),
          ) as ExamSettlementAdminDescriptor;
          expect(winnerDescAfter).toEqual(winnerDescBefore);

          const listAfterConflict = runRecoveryCli([
            "list",
            "--repo-root",
            repoRoot,
            "--data-dir",
            dataDir,
          ]);
          expect(listAfterConflict.status).toBe(0);
          const pending = listAfterConflict.json?.pending as {
            attemptId: string;
            measuredMicroMyr: number;
          }[];
          expect(pending).toHaveLength(1);

          faultDb.exec("DROP TRIGGER exclusive_owner_block_measured;");
          const recovered = runRecoveryCli([
            "retry",
            pending[0]!.attemptId,
            "--repo-root",
            repoRoot,
            "--data-dir",
            dataDir,
          ]);
          expect(recovered.status).toBe(0);
          expect(
            (recovered.json?.result as { ok: boolean; record: { measuredMicroMyr: number } }).record
              .measuredMicroMyr,
          ).toBe(pending[0]!.measuredMicroMyr);
          expect(loopback.captured).toHaveLength(1);
        } finally {
          faultDb.close();
        }
      } finally {
        const stopResult = await primary.stop();
        expect(stopResult.code).toBe(0);
      }
      expect(existsSync(seeded.descriptorPath)).toBe(false);

      // 4. Uncertain corrupt/incomplete descriptor -> refused without deleting or overwriting!
      writeFileSync(seeded.descriptorPath, "{ incomplete", "utf8");
      const corruptPort = await allocateFreePort();
      const corruptAttempt = await trySpawnStandardLauncherServer({
        repoRoot,
        dataDir,
        port: corruptPort,
        liveEnabled: true,
        authFilePath: seeded.authFilePath,
        loopbackBaseUrl: loopback.baseUrl,
      });
      expect(corruptAttempt.started).toBe(false);
      expect(corruptAttempt.exitCode).toBe(1);
      expect(readFileSync(seeded.descriptorPath, "utf8")).toBe("{ incomplete");

      // 5. Dead PID with STILL-ACTIVE loopback port -> treated as uncertain active instance (refused)!
      const activeDecoy = net.createServer();
      await new Promise<void>((resolve) => activeDecoy.listen(0, "127.0.0.1", () => resolve()));
      const decoyPort = (activeDecoy.address() as AddressInfo).port;
      const deadPid = 2_000_000_000;
      const decoyDescriptor = JSON.stringify({
        version: 1,
        pid: deadPid,
        host: "127.0.0.1",
        port: decoyPort,
        token: randomBytes(32).toString("hex"),
        startedAt: FIXED_NOW_ISO,
      });
      writeFileSync(seeded.descriptorPath, decoyDescriptor, "utf8");
      try {
        const decoyPortAttempt = await trySpawnStandardLauncherServer({
          repoRoot,
          dataDir,
          port: await allocateFreePort(),
          liveEnabled: true,
          authFilePath: seeded.authFilePath,
          loopbackBaseUrl: loopback.baseUrl,
        });
        expect(decoyPortAttempt.started).toBe(false);
        expect(decoyPortAttempt.exitCode).toBe(1);
        expect(decoyPortAttempt.stderr).toMatch(/uncertain active instance/i);
        expect(readFileSync(seeded.descriptorPath, "utf8")).toBe(decoyDescriptor);
      } finally {
        await new Promise<void>((resolve) => activeDecoy.close(() => resolve()));
      }

      // 6. Confirmed-stale descriptor (ESRCH dead PID + ECONNREFUSED closed port) -> safely reclaimed!
      const reclaimedAttempt = await trySpawnStandardLauncherServer({
        repoRoot,
        dataDir,
        port: await allocateFreePort(),
        liveEnabled: true,
        authFilePath: seeded.authFilePath,
        loopbackBaseUrl: loopback.baseUrl,
      });
      expect(reclaimedAttempt.started).toBe(true);
      const reclaimedDesc = JSON.parse(
        readFileSync(seeded.descriptorPath, "utf8"),
      ) as ExamSettlementAdminDescriptor;
      expect(reclaimedDesc.pid).toBe(reclaimedAttempt.server!.pid);
      await reclaimedAttempt.server!.stop();
      expect(existsSync(seeded.descriptorPath)).toBe(false);
    },
    MULTI_SERVER_TEST_TIMEOUT_MS,
  );

  it(
    "enforces fail-closed private descriptor permissions (positive private control, inheritable BUILTIN\\Users negative control, and parent-replacement risk)",
    async () => {
      const loopback = await startLoopbackGeminiServer();

      if (process.platform === "win32") {
        // --- Positive control: explicitly private Windows directory (protected DACL, current user + SYSTEM + Admins only) ---
        const posRoot = createTempRoot();
        const posDataDir = ".data/win-private-pos";
        const posSeeded = seedDisposableWorkspace(posRoot, posDataDir);
        const posDirPath = path.join(posRoot, posDataDir);
        const currentUserSid = makePrivateWindowsDirectory(posDirPath);

        const posAttempt = await trySpawnStandardLauncherServer({
          repoRoot: posRoot,
          dataDir: posDataDir,
          port: await allocateFreePort(),
          liveEnabled: true,
          authFilePath: posSeeded.authFilePath,
          loopbackBaseUrl: loopback.baseUrl,
        });
        expect(posAttempt.started).toBe(true);
        try {
          expect(existsSync(posSeeded.descriptorPath)).toBe(true);
          const fileAcl = inspectWindowsAclForTest(posSeeded.descriptorPath);
          const allowed = new Set([currentUserSid, "S-1-5-18", "S-1-5-32-544"]);
          expect(fileAcl.protected).toBe(true);
          expect(allowed.has(fileAcl.ownerSid)).toBe(true);
          expect(fileAcl.rules.length).toBeGreaterThanOrEqual(1);
          for (const rule of fileAcl.rules) {
            expect(rule.inherited).toBe(false);
            if (rule.type === "Allow") {
              expect(allowed.has(rule.sid)).toBe(true);
            }
          }
          const desc = JSON.parse(
            readFileSync(posSeeded.descriptorPath, "utf8"),
          ) as ExamSettlementAdminDescriptor;
          expect(desc.token).toMatch(/^[0-9a-f]{64}$/);
        } finally {
          await posAttempt.server?.stop();
        }
        expect(existsSync(posSeeded.descriptorPath)).toBe(false);

        // --- Negative control A: inheritable BUILTIN\Users (S-1-5-32-545) read grant on parent directory ---
        const negRoot = createTempRoot();
        const negParent = path.join(negRoot, ".data");
        mkdirSync(negParent, { recursive: true });
        execFileSync("icacls", [negParent, "/grant", "*S-1-5-32-545:(OI)(CI)(R)"], {
          encoding: "utf8",
          windowsHide: true,
        });
        const negDataDir = ".data/inherited-users-read";
        const negSeeded = seedDisposableWorkspace(negRoot, negDataDir);
        const negPort = await allocateFreePort();
        const negAttempt = await trySpawnStandardLauncherServer({
          repoRoot: negRoot,
          dataDir: negDataDir,
          port: negPort,
          liveEnabled: true,
          authFilePath: negSeeded.authFilePath,
          loopbackBaseUrl: loopback.baseUrl,
        });
        expect(negAttempt.started).toBe(false);
        expect(negAttempt.exitCode).toBe(1);
        expect(negAttempt.stderr).toMatch(/S-1-5-32-545/);
        expect(negAttempt.stderr).toMatch(/inherited/i);
        expect(existsSync(negSeeded.descriptorPath)).toBe(false);
        await expect(fetch(`http://127.0.0.1:${negPort}/api/v1/health`)).rejects.toThrow();

        // --- Negative control B: parent grants BUILTIN\Users Modify/DeleteChild even when child is locked down ---
        const repRoot = createTempRoot();
        const repParent = path.join(repRoot, ".data");
        mkdirSync(repParent, { recursive: true });
        execFileSync("icacls", [repParent, "/grant", "*S-1-5-32-545:(OI)(CI)(M)"], {
          encoding: "utf8",
          windowsHide: true,
        });
        const repDataDir = ".data/child-locked-parent-writable";
        const repSeeded = seedDisposableWorkspace(repRoot, repDataDir);
        const repDirPath = path.join(repRoot, repDataDir);
        makePrivateWindowsDirectory(repDirPath);
        const repAttempt = await trySpawnStandardLauncherServer({
          repoRoot: repRoot,
          dataDir: repDataDir,
          port: await allocateFreePort(),
          liveEnabled: true,
          authFilePath: repSeeded.authFilePath,
          loopbackBaseUrl: loopback.baseUrl,
        });
        expect(repAttempt.started).toBe(false);
        expect(repAttempt.exitCode).toBe(1);
        expect(repAttempt.stderr).toMatch(/S-1-5-32-545/);
        expect(repAttempt.stderr).toMatch(/replacement/i);
        expect(existsSync(repSeeded.descriptorPath)).toBe(false);

        // --- Regression control C: standard launcher succeeds even when parent PSModulePath is shadowed by incompatible PowerShell 7 module ---
        const shadowedModulesRoot = createTempRoot();
        const shadowedSecMod = path.join(shadowedModulesRoot, "Microsoft.PowerShell.Security");
        mkdirSync(shadowedSecMod, { recursive: true });
        writeFileSync(
          path.join(shadowedSecMod, "Microsoft.PowerShell.Security.psd1"),
          "@{ ModuleVersion = '7.0.0.0'; RootModule = 'Microsoft.PowerShell.Security.psm1'; CmdletsToExport = @('Get-Acl', 'Set-Acl') }\n",
          "utf8",
        );
        writeFileSync(
          path.join(shadowedSecMod, "Microsoft.PowerShell.Security.psm1"),
          "throw 'Simulated incompatible PowerShell 7 Microsoft.PowerShell.Security module'\n",
          "utf8",
        );
        const psRoot = createTempRoot();
        const psDataDir = ".data/win-shadowed-psmodulepath";
        const psSeeded = seedDisposableWorkspace(psRoot, psDataDir);
        const psAttempt = await trySpawnStandardLauncherServer({
          repoRoot: psRoot,
          dataDir: psDataDir,
          port: await allocateFreePort(),
          liveEnabled: true,
          authFilePath: psSeeded.authFilePath,
          loopbackBaseUrl: loopback.baseUrl,
          envOverrides: {
            PSModulePath: shadowedModulesRoot,
          },
        });
        expect(psAttempt.started).toBe(true);
        try {
          expect(existsSync(psSeeded.descriptorPath)).toBe(true);
          const fileAcl = inspectWindowsAclForTest(psSeeded.descriptorPath);
          expect(fileAcl.protected).toBe(true);
        } finally {
          await psAttempt.server?.stop();
        }
        expect(existsSync(psSeeded.descriptorPath)).toBe(false);
      } else {
        // POSIX positive (0o700) & negative (0o755 group/other readable) controls
        const posRoot = createTempRoot();
        const posDataDir = ".data/posix-private";
        const posSeeded = seedDisposableWorkspace(posRoot, posDataDir);
        chmodSync(path.join(posRoot, posDataDir), 0o700);
        const posAttempt = await trySpawnStandardLauncherServer({
          repoRoot: posRoot,
          dataDir: posDataDir,
          port: await allocateFreePort(),
          liveEnabled: true,
          authFilePath: posSeeded.authFilePath,
          loopbackBaseUrl: loopback.baseUrl,
        });
        expect(posAttempt.started).toBe(true);
        await posAttempt.server?.stop();

        const negRoot = createTempRoot();
        const negDataDir = ".data/posix-world-readable";
        const negSeeded = seedDisposableWorkspace(negRoot, negDataDir);
        chmodSync(path.join(negRoot, negDataDir), 0o755);
        const negAttempt = await trySpawnStandardLauncherServer({
          repoRoot: negRoot,
          dataDir: negDataDir,
          port: await allocateFreePort(),
          liveEnabled: true,
          authFilePath: negSeeded.authFilePath,
          loopbackBaseUrl: loopback.baseUrl,
        });
        expect(negAttempt.started).toBe(false);
        expect(negAttempt.exitCode).toBe(1);
        expect(existsSync(negSeeded.descriptorPath)).toBe(false);
      }
    },
    MULTI_SERVER_TEST_TIMEOUT_MS,
  );
});
