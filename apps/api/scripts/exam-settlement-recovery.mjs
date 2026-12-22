import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DESCRIPTOR_FILE = "exam-settlement-admin.json";
const INTENT_HEADER = "x-paperforge-admin-intent";
const INTENT_VALUE = "exam-settlement-recovery";
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function defaultRepoRoot() {
  return path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
}

function parseCliArgs(rawArgv) {
  const argv = rawArgv[0] === "--" ? rawArgv.slice(1) : rawArgv;
  const positionals = [];
  let repoRoot = defaultRepoRoot();
  let dataDir = process.env.DATA_DIR?.trim() || ".data";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--data-dir") {
      const value = argv[i + 1];
      if (!value) {
        throw new Error("Missing value for --data-dir.");
      }
      dataDir = value;
      i += 1;
      continue;
    }
    if (arg === "--repo-root") {
      const value = argv[i + 1];
      if (!value) {
        throw new Error("Missing value for --repo-root.");
      }
      repoRoot = path.resolve(value);
      i += 1;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      return { action: "help" };
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown option "${arg}".`);
    }
    positionals.push(arg);
  }

  const [action, attemptId, ...rest] = positionals;
  if (!action || rest.length > 0) {
    throw new Error(
      "Usage: exam-settlement-recovery.mjs <list | get <attemptId> | retry <attemptId>> [--data-dir <dir>] [--repo-root <dir>]",
    );
  }
  if (action !== "list" && action !== "get" && action !== "retry") {
    throw new Error(`Unsupported command "${action}". Expected "list", "get", or "retry".`);
  }
  if (action === "list" && attemptId !== undefined) {
    throw new Error('The "list" command does not accept an attemptId argument.');
  }
  if ((action === "get" || action === "retry") && (!attemptId || !UUID_V4_RE.test(attemptId))) {
    throw new Error(`The "${action}" command requires a valid UUIDv4 attemptId.`);
  }

  return { action, attemptId, repoRoot, dataDir };
}

function loadAdminDescriptor(repoRoot, dataDir) {
  const descriptorPath = path.resolve(repoRoot, dataDir, DESCRIPTOR_FILE);
  const stats = lstatSync(descriptorPath, { throwIfNoEntry: false });
  if (!stats) {
    throw new Error(
      `No running live examination settlement admin descriptor found at "${descriptorPath}". Ensure the PaperForge server is running with live Gemini examination generation enabled; if the originating process already terminated, use audited operator recovery (recoverAbandonedActiveTransport) instead.`,
    );
  }
  if (!stats.isFile() || stats.isSymbolicLink() || stats.nlink !== 1) {
    throw new Error(`Refusing to read non-regular descriptor at "${descriptorPath}".`);
  }
  if (process.platform !== "win32" && (stats.mode & 0o077) !== 0) {
    throw new Error(
      `Refusing to trust settlement recovery descriptor at "${descriptorPath}" with group/other permissions (mode 0o${(stats.mode & 0o777).toString(8)}).`,
    );
  }
  const parsed = JSON.parse(readFileSync(descriptorPath, "utf8"));
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    parsed.version !== 1 ||
    parsed.host !== "127.0.0.1" ||
    typeof parsed.port !== "number" ||
    !Number.isInteger(parsed.port) ||
    parsed.port <= 0 ||
    parsed.port > 65535 ||
    typeof parsed.token !== "string" ||
    parsed.token.length < 32
  ) {
    throw new Error(`Malformed operator admin descriptor at "${descriptorPath}".`);
  }
  return { descriptorPath, descriptor: parsed };
}

async function main() {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.action === "help") {
    console.log(
      [
        "PaperForge Operator-Only Live Exam Settlement Recovery CLI",
        "",
        "Usage:",
        "  pnpm exam:settlement-recovery list [--data-dir <dir>] [--repo-root <dir>]",
        "  pnpm exam:settlement-recovery get <attemptId> [--data-dir <dir>] [--repo-root <dir>]",
        "  pnpm exam:settlement-recovery retry <attemptId> [--data-dir <dir>] [--repo-root <dir>]",
      ].join("\n"),
    );
    return;
  }

  const { descriptor } = loadAdminDescriptor(parsed.repoRoot, parsed.dataDir);
  const baseUrl = `http://${descriptor.host}:${descriptor.port}`;
  const headers = {
    authorization: `Bearer ${descriptor.token}`,
    [INTENT_HEADER]: INTENT_VALUE,
  };

  let response;
  if (parsed.action === "list") {
    response = await fetch(`${baseUrl}/pending`, {
      method: "GET",
      headers,
      redirect: "error",
    });
  } else if (parsed.action === "get") {
    response = await fetch(`${baseUrl}/pending/${encodeURIComponent(parsed.attemptId)}`, {
      method: "GET",
      headers,
      redirect: "error",
    });
  } else {
    response = await fetch(`${baseUrl}/retry`, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
      },
      body: JSON.stringify({ attemptId: parsed.attemptId }),
      redirect: "error",
    });
  }

  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Unexpected non-JSON response (HTTP ${response.status}): ${text}`);
  }

  console.log(JSON.stringify(json, null, 2));

  if (!response.ok) {
    process.exitCode = 1;
    return;
  }
  if (parsed.action === "retry" && json?.result?.ok !== true) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[exam-settlement-recovery] ${message}`);
  process.exitCode = 1;
});
