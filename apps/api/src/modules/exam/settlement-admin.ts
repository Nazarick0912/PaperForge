import { execFileSync } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  closeSync,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import path from "node:path";
import { z } from "zod";
import type { LiveExamGenerationController } from "./live-exam-generation.js";

export const EXAM_SETTLEMENT_ADMIN_DESCRIPTOR_FILE = "exam-settlement-admin.json";
export const EXAM_SETTLEMENT_ADMIN_INTENT_HEADER = "x-paperforge-admin-intent";
export const EXAM_SETTLEMENT_ADMIN_INTENT_VALUE = "exam-settlement-recovery";

const RECLAIM_LOCK_FILE = "exam-settlement-admin.reclaim.lock";
const MAX_RETRY_BODY_BYTES = 1024;
const WINDOWS_ACL_TIMEOUT_MS = 30_000;
const STALE_PORT_PROBE_TIMEOUT_MS = 500;
const MAX_DIAGNOSTIC_DETAIL_CHARS = 240;

const WINDOWS_POWERSHELL_BASE_ARGS = [
  "-NoLogo",
  "-NoProfile",
  "-NonInteractive",
  "-InputFormat",
  "None",
  "-OutputFormat",
  "Text",
  "-Command",
] as const;

/**
 * Stable Windows well-known security identifiers (locale-independent):
 * - S-1-5-18: NT AUTHORITY\SYSTEM
 * - S-1-5-32-544: BUILTIN\Administrators
 */
const WINDOWS_TRUSTED_SYSTEM_SIDS = new Set(["S-1-5-18", "S-1-5-32-544"]);
const WINDOWS_SID_PATTERN = /^S-1-[0-9-]+$/;

/**
 * Windows directory mutation / replacement rights bitmask:
 * FILE_ADD_FILE (0x2) | FILE_ADD_SUBDIRECTORY (0x4) | FILE_WRITE_EA (0x10) |
 * FILE_DELETE_CHILD (0x40) | FILE_WRITE_ATTRIBUTES (0x100) | DELETE (0x10000) |
 * WRITE_DAC (0x40000) | WRITE_OWNER (0x80000) | GENERIC_ALL (0x10000000) |
 * GENERIC_WRITE (0x40000000).
 */
const WINDOWS_DIRECTORY_MUTATION_RIGHTS_MASK = 0x500d0156;

const UuidV4ParamSchema = z.uuidv4();
const RetrySettlementRequestSchema = z.strictObject({
  attemptId: z.uuidv4(),
});

const AdminDescriptorSchema = z.strictObject({
  version: z.literal(1),
  pid: z.number().int().positive(),
  host: z.literal("127.0.0.1"),
  port: z.number().int().min(1).max(65535),
  token: z.string().regex(/^[0-9a-f]{64}$/),
  startedAt: z.string().min(1),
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

interface WindowsAclRule {
  readonly sid: string;
  readonly type: "Allow" | "Deny";
  readonly rights: number;
  readonly inherited: boolean;
}

interface WindowsAclSnapshot {
  readonly currentUserSid: string;
  readonly ownerSid: string;
  readonly protected: boolean;
  readonly rules: readonly WindowsAclRule[];
}

interface WindowsDirectoryAndParentAclSnapshot {
  readonly currentUserSid: string;
  readonly directory: {
    readonly ownerSid: string;
    readonly protected: boolean;
    readonly rules: readonly WindowsAclRule[];
  };
  readonly parent: {
    readonly ownerSid: string;
    readonly protected: boolean;
    readonly rules: readonly WindowsAclRule[];
  } | null;
}

interface FileIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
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

function resolveWindowsSystemRoot(): string {
  return process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
}

function resolveWindowsPowerShellPath(): string {
  const systemRoot = resolveWindowsSystemRoot();
  const canonical = path.join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  return existsSync(canonical) ? canonical : "powershell.exe";
}

function buildIsolatedWindowsPowerShellEnv(extraEnv: Record<string, string>): NodeJS.ProcessEnv {
  const systemRoot = resolveWindowsSystemRoot();
  const system32 = path.join(systemRoot, "System32");
  const nativePsModulePath = path.join(system32, "WindowsPowerShell", "v1.0", "Modules");
  const isolated: NodeJS.ProcessEnv = {
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    PSModulePath: nativePsModulePath,
    ComSpec: process.env.ComSpec || path.join(system32, "cmd.exe"),
    PATHEXT: process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD",
    PATH: `${system32};${systemRoot}`,
  };
  for (const key of [
    "TEMP",
    "TMP",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramData",
    "USERNAME",
    "USERDOMAIN",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
  ] as const) {
    const value = process.env[key];
    if (value !== undefined) {
      isolated[key] = value;
    }
  }
  return {
    ...isolated,
    ...extraEnv,
  };
}

function formatSubprocessFailureDiagnostics(error: unknown, durationMs: number): string {
  const rec = typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
  const code = typeof rec.code === "string" && rec.code.length > 0 ? rec.code : "none";
  const status = typeof rec.status === "number" ? String(rec.status) : "null";
  const signal = typeof rec.signal === "string" && rec.signal.length > 0 ? rec.signal : "null";
  const rawStderr =
    typeof rec.stderr === "string"
      ? rec.stderr
      : Buffer.isBuffer(rec.stderr)
        ? rec.stderr.toString("utf8")
        : "";
  const stderrLines = rawStderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  let lastStage = "none";
  let firstErrorLine: string | undefined;
  for (const line of stderrLines) {
    if (line.startsWith("STAGE:")) {
      const stage = line.slice("STAGE:".length).trim();
      if (/^[a-z0-9-]+$/i.test(stage)) {
        lastStage = stage;
      }
      continue;
    }
    if (firstErrorLine === undefined) {
      firstErrorLine = line;
    }
  }

  const fallbackMessage = error instanceof Error ? error.message.split(/\r?\n/)[0]?.trim() : "";
  const rawDetail = firstErrorLine || fallbackMessage || "subprocess failed";
  const safeDetail =
    rawDetail.length > MAX_DIAGNOSTIC_DETAIL_CHARS
      ? `${rawDetail.slice(0, MAX_DIAGNOSTIC_DETAIL_CHARS)}...`
      : rawDetail;
  return `durationMs=${durationMs}, lastStage=${lastStage}, code=${code}, status=${status}, signal=${signal}: ${safeDetail}`;
}

function parseWindowsAclLines(
  rawOutput: string,
  expectedTags: readonly string[],
  contextLabel: string,
): {
  readonly currentUserSid: string;
  readonly entries: ReadonlyMap<
    string,
    {
      readonly ownerSid: string;
      readonly protected: boolean;
      readonly rules: readonly WindowsAclRule[];
    }
  >;
} {
  let currentUserSid: string | null = null;
  const owners = new Map<string, { ownerSid: string; protected: boolean }>();
  const rulesByTag = new Map<string, WindowsAclRule[]>();

  const lines = rawOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  for (const line of lines) {
    const parts = line.split("|");
    if (parts[0] === "CUR" && parts.length === 2) {
      const sid = parts[1]!;
      if (!WINDOWS_SID_PATTERN.test(sid)) {
        throw new Error(`Invalid current user SID returned during ACL check for ${contextLabel}.`);
      }
      currentUserSid = sid;
      continue;
    }
    if (parts.length === 4 && parts[1] === "OWNER") {
      const [tag, , ownerSid, protFlag] = parts;
      if (
        !ownerSid ||
        !WINDOWS_SID_PATTERN.test(ownerSid) ||
        (protFlag !== "0" && protFlag !== "1")
      ) {
        throw new Error(`Invalid Windows ACL owner metadata returned for ${contextLabel}.`);
      }
      owners.set(tag!, { ownerSid, protected: protFlag === "1" });
      if (!rulesByTag.has(tag!)) {
        rulesByTag.set(tag!, []);
      }
      continue;
    }
    if (parts.length === 6 && parts[1] === "ACE") {
      const [tag, , sid, type, rawRights, inhFlag] = parts;
      const parsedRights = Number.parseInt(rawRights ?? "", 10);
      if (
        !sid ||
        !WINDOWS_SID_PATTERN.test(sid) ||
        (type !== "Allow" && type !== "Deny") ||
        !Number.isFinite(parsedRights) ||
        (inhFlag !== "0" && inhFlag !== "1")
      ) {
        throw new Error(`Invalid Windows ACE entry returned for ${contextLabel}.`);
      }
      const list = rulesByTag.get(tag!) ?? [];
      list.push({
        sid,
        type,
        rights: parsedRights >>> 0,
        inherited: inhFlag === "1",
      });
      rulesByTag.set(tag!, list);
      continue;
    }
    throw new Error(`Unexpected Windows ACL inspection output line for ${contextLabel}.`);
  }

  if (currentUserSid === null) {
    throw new Error(
      "Unable to resolve current Windows user Security Identifier (SID); refusing to publish bearer token.",
    );
  }

  const entries = new Map<
    string,
    {
      readonly ownerSid: string;
      readonly protected: boolean;
      readonly rules: readonly WindowsAclRule[];
    }
  >();
  for (const tag of expectedTags) {
    const ownerInfo = owners.get(tag);
    if (!ownerInfo) {
      throw new Error(`Missing Windows ACL section "${tag}" for ${contextLabel} (fail-closed).`);
    }
    entries.set(tag, {
      ownerSid: ownerInfo.ownerSid,
      protected: ownerInfo.protected,
      rules: rulesByTag.get(tag) ?? [],
    });
  }

  return { currentUserSid, entries };
}

function inspectWindowsDirectoryAndParentAcls(
  dirPath: string,
  parentPath: string | null,
): WindowsDirectoryAndParentAclSnapshot {
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    "$PSModuleAutoLoadingPreference = 'None'",
    "[System.Console]::Error.WriteLine('STAGE:start')",
    "$cur = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    "function Emit-Acl([string]$tag, [System.Security.AccessControl.FileSystemSecurity]$acl) {",
    "  $owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value",
    "  $prot = if ($acl.AreAccessRulesProtected) { '1' } else { '0' }",
    '  [System.Console]::WriteLine("$tag|OWNER|$owner|$prot")',
    "  foreach ($r in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {",
    "    $inh = if ($r.IsInherited) { '1' } else { '0' }",
    '    [System.Console]::WriteLine("$tag|ACE|$($r.IdentityReference.Value)|$($r.AccessControlType)|$([int]$r.FileSystemRights)|$inh")',
    "  }",
    "}",
    '[System.Console]::WriteLine("CUR|$cur")',
    "Emit-Acl 'DIR' ([System.IO.Directory]::GetAccessControl($env:PF_ACL_DIR))",
    "[System.Console]::Error.WriteLine('STAGE:dir-acl')",
    "if ($env:PF_ACL_PARENT) {",
    "  Emit-Acl 'PAR' ([System.IO.Directory]::GetAccessControl($env:PF_ACL_PARENT))",
    "  [System.Console]::Error.WriteLine('STAGE:parent-acl')",
    "}",
    "[System.Console]::Error.WriteLine('STAGE:done')",
  ].join("\n");

  const startedAt = performance.now();
  let rawOutput: string;
  try {
    rawOutput = execFileSync(
      resolveWindowsPowerShellPath(),
      [...WINDOWS_POWERSHELL_BASE_ARGS, psScript],
      {
        env: buildIsolatedWindowsPowerShellEnv({
          PF_ACL_DIR: dirPath,
          PF_ACL_PARENT: parentPath ?? "",
        }),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: WINDOWS_ACL_TIMEOUT_MS,
        windowsHide: true,
      },
    );
  } catch (error) {
    const durationMs = Math.round(performance.now() - startedAt);
    throw new Error(
      `Unable to verify Windows DACL confidentiality for operator admin directory "${dirPath}" (fail-closed; ${formatSubprocessFailureDiagnostics(error, durationMs)})`,
      { cause: error },
    );
  }

  const expectedTags = parentPath !== null ? ["DIR", "PAR"] : ["DIR"];
  const parsed = parseWindowsAclLines(rawOutput, expectedTags, dirPath);
  return {
    currentUserSid: parsed.currentUserSid,
    directory: parsed.entries.get("DIR")!,
    parent: parentPath !== null ? (parsed.entries.get("PAR") ?? null) : null,
  };
}

function hardenAndVerifyWindowsDescriptorAcl(descriptorPath: string): WindowsAclSnapshot {
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    "$PSModuleAutoLoadingPreference = 'None'",
    "[System.Console]::Error.WriteLine('STAGE:start')",
    "$target = $env:PF_ACL_FILE",
    "$curUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
    "$acl = [System.Security.AccessControl.FileSecurity]::new()",
    "$acl.SetAccessRuleProtection($true, $false)",
    "$rights = [System.Security.AccessControl.FileSystemRights]::FullControl",
    "$allow = [System.Security.AccessControl.AccessControlType]::Allow",
    "$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($curUser, $rights, $allow))",
    "$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new([System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'), $rights, $allow))",
    "$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new([System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'), $rights, $allow))",
    "[System.Console]::Error.WriteLine('STAGE:constructed')",
    "[System.IO.File]::SetAccessControl($target, $acl)",
    "[System.Console]::Error.WriteLine('STAGE:set-acl')",
    "$verified = [System.IO.File]::GetAccessControl($target)",
    "[System.Console]::Error.WriteLine('STAGE:get-acl')",
    "$owner = $verified.GetOwner([System.Security.Principal.SecurityIdentifier]).Value",
    "$prot = if ($verified.AreAccessRulesProtected) { '1' } else { '0' }",
    '[System.Console]::WriteLine("CUR|$($curUser.Value)")',
    '[System.Console]::WriteLine("FILE|OWNER|$owner|$prot")',
    "foreach ($r in $verified.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {",
    "  $inh = if ($r.IsInherited) { '1' } else { '0' }",
    '  [System.Console]::WriteLine("FILE|ACE|$($r.IdentityReference.Value)|$($r.AccessControlType)|$([int]$r.FileSystemRights)|$inh")',
    "}",
    "[System.Console]::Error.WriteLine('STAGE:done')",
  ].join("\n");

  const startedAt = performance.now();
  let rawOutput: string;
  try {
    rawOutput = execFileSync(
      resolveWindowsPowerShellPath(),
      [...WINDOWS_POWERSHELL_BASE_ARGS, psScript],
      {
        env: buildIsolatedWindowsPowerShellEnv({
          PF_ACL_FILE: descriptorPath,
        }),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: WINDOWS_ACL_TIMEOUT_MS,
        windowsHide: true,
      },
    );
  } catch (error) {
    const durationMs = Math.round(performance.now() - startedAt);
    throw new Error(
      `Failed to enforce Windows owner-only DACL on operator admin descriptor "${descriptorPath}" before token publication (fail-closed; ${formatSubprocessFailureDiagnostics(error, durationMs)})`,
      { cause: error },
    );
  }

  const parsed = parseWindowsAclLines(rawOutput, ["FILE"], descriptorPath);
  const fileEntry = parsed.entries.get("FILE")!;
  return {
    currentUserSid: parsed.currentUserSid,
    ownerSid: fileEntry.ownerSid,
    protected: fileEntry.protected,
    rules: fileEntry.rules,
  };
}

function assertWindowsAllowedPrincipals(
  snapshot: {
    readonly currentUserSid: string;
    readonly ownerSid: string;
    readonly protected: boolean;
    readonly rules: readonly WindowsAclRule[];
  },
  kind: "directory" | "file",
  targetPath: string,
): void {
  const allowedSids = new Set([snapshot.currentUserSid, ...WINDOWS_TRUSTED_SYSTEM_SIDS]);
  if (!allowedSids.has(snapshot.ownerSid)) {
    throw new Error(
      `Refusing to publish settlement recovery token: Windows ${kind} "${targetPath}" is owned by unauthorized SID "${snapshot.ownerSid}" (expected current user "${snapshot.currentUserSid}", S-1-5-18, or S-1-5-32-544).`,
    );
  }
  if (kind === "file" && !snapshot.protected) {
    throw new Error(
      `Refusing to publish settlement recovery token: Windows descriptor "${targetPath}" does not have protected (non-inheriting) DACL enforcement.`,
    );
  }

  let currentUserAllowed = false;
  for (const rule of snapshot.rules) {
    if (rule.type === "Deny" && rule.sid === snapshot.currentUserSid) {
      throw new Error(
        `Refusing to publish settlement recovery token: Windows ${kind} "${targetPath}" contains a Deny ACE for current user SID "${snapshot.currentUserSid}".`,
      );
    }
    if (rule.type === "Allow") {
      if (!allowedSids.has(rule.sid)) {
        const origin = rule.inherited ? "inherited" : "explicit";
        throw new Error(
          `Refusing to publish settlement recovery token: Windows ${kind} "${targetPath}" grants ${origin} access (rights=0x${rule.rights.toString(16)}) to unauthorized SID "${rule.sid}". Restrict the directory DACL to the current operator user, SYSTEM (S-1-5-18), and Administrators (S-1-5-32-544) with inheritance protected.`,
        );
      }
      if (rule.sid === snapshot.currentUserSid) {
        currentUserAllowed = true;
      }
    }
  }

  if (!currentUserAllowed && !WINDOWS_TRUSTED_SYSTEM_SIDS.has(snapshot.currentUserSid)) {
    throw new Error(
      `Refusing to publish settlement recovery token: Windows ${kind} "${targetPath}" does not grant effective access to current user SID "${snapshot.currentUserSid}".`,
    );
  }
}

function assertWindowsParentNotUnauthorizedWritable(
  currentUserSid: string,
  parentAcl: {
    readonly ownerSid: string;
    readonly rules: readonly WindowsAclRule[];
  },
  parentPath: string,
): void {
  const allowedSids = new Set([currentUserSid, ...WINDOWS_TRUSTED_SYSTEM_SIDS]);
  for (const rule of parentAcl.rules) {
    if (rule.type !== "Allow" || allowedSids.has(rule.sid)) {
      continue;
    }
    if ((rule.rights & WINDOWS_DIRECTORY_MUTATION_RIGHTS_MASK) !== 0) {
      const origin = rule.inherited ? "inherited" : "explicit";
      throw new Error(
        `Refusing to publish settlement recovery token: parent directory "${parentPath}" grants ${origin} write/delete rights (0x${rule.rights.toString(16)}) to unauthorized SID "${rule.sid}", exposing the admin directory to unauthorized replacement.`,
      );
    }
  }
}

function assertPrivateAdminDirectory(dirPath: string): void {
  const stats = lstatSync(dirPath, { throwIfNoEntry: false });
  if (stats === undefined) {
    mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }
  const verifiedStats = lstatSync(dirPath, { throwIfNoEntry: false });
  if (!verifiedStats || !verifiedStats.isDirectory() || verifiedStats.isSymbolicLink()) {
    throw new Error(
      `Operator admin directory "${dirPath}" must be a physical non-symlink directory.`,
    );
  }

  const parentPath = path.dirname(dirPath);
  const hasDistinctParent = parentPath !== dirPath;
  if (hasDistinctParent) {
    const parentStats = lstatSync(parentPath, { throwIfNoEntry: false });
    if (!parentStats || !parentStats.isDirectory() || parentStats.isSymbolicLink()) {
      throw new Error(
        `Parent of operator admin directory "${parentPath}" must be a physical non-symlink directory.`,
      );
    }
  }

  if (process.platform === "win32") {
    const snapshot = inspectWindowsDirectoryAndParentAcls(
      dirPath,
      hasDistinctParent ? parentPath : null,
    );
    assertWindowsAllowedPrincipals(
      {
        currentUserSid: snapshot.currentUserSid,
        ...snapshot.directory,
      },
      "directory",
      dirPath,
    );
    if (snapshot.parent !== null && hasDistinctParent) {
      assertWindowsParentNotUnauthorizedWritable(
        snapshot.currentUserSid,
        snapshot.parent,
        parentPath,
      );
    }
    return;
  }

  // POSIX owner-only directory confidentiality & replacement validation
  const currentUid = typeof process.getuid === "function" ? process.getuid() : null;
  if (currentUid !== null && verifiedStats.uid !== currentUid) {
    throw new Error(
      `Refusing to publish settlement recovery token: POSIX directory "${dirPath}" is owned by uid ${verifiedStats.uid} (expected ${currentUid}).`,
    );
  }
  if ((verifiedStats.mode & 0o077) !== 0) {
    throw new Error(
      `Refusing to publish settlement recovery token: POSIX directory "${dirPath}" has group/other permissions (mode 0o${(verifiedStats.mode & 0o777).toString(8)}); require owner-only 0o700.`,
    );
  }
  if (hasDistinctParent) {
    const parentStats = lstatSync(parentPath);
    const groupOrWorldWritable = (parentStats.mode & 0o022) !== 0;
    const hasStickyBit = (parentStats.mode & 0o1000) !== 0;
    const parentOwnedByTrusted =
      currentUid === null || parentStats.uid === currentUid || parentStats.uid === 0;
    if (groupOrWorldWritable && !hasStickyBit) {
      throw new Error(
        `Refusing to publish settlement recovery token: parent directory "${parentPath}" is group/world-writable without sticky bit (mode 0o${(parentStats.mode & 0o7777).toString(8)}), exposing "${dirPath}" to unauthorized replacement.`,
      );
    }
    if (!parentOwnedByTrusted && !hasStickyBit) {
      throw new Error(
        `Refusing to publish settlement recovery token: parent directory "${parentPath}" is owned by uid ${parentStats.uid} without sticky-bit protection.`,
      );
    }
  }
}

function isProcessConfirmedDead(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code?: unknown }).code)
        : "";
    return code === "ESRCH";
  }
}

function probeLoopbackPortConfirmedRefused(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (confirmedRefused: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(confirmedRefused);
    };
    socket.setTimeout(STALE_PORT_PROBE_TIMEOUT_MS, () => finish(false));
    socket.once("connect", () => finish(false));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      finish(error.code === "ECONNREFUSED");
    });
  });
}

function sameFileIdentity(
  stats: { readonly dev: bigint; readonly ino: bigint },
  identity: FileIdentity,
): boolean {
  return stats.dev === identity.dev && stats.ino === identity.ino;
}

function removeClaimedFileIfMatching(filePath: string, identity: FileIdentity): void {
  try {
    const current = lstatSync(filePath, { throwIfNoEntry: false, bigint: true });
    if (
      current &&
      current.isFile() &&
      !current.isSymbolicLink() &&
      sameFileIdentity(current, identity)
    ) {
      unlinkSync(filePath);
    }
  } catch {
    // Best-effort cleanup of a failed startup claim; never disturb any other owner.
  }
}

async function claimExclusiveDescriptorFd(
  dataDirPath: string,
  descriptorPath: string,
): Promise<{ readonly fd: number; readonly identity: FileIdentity }> {
  const tryOpenExclusive = (): { readonly fd: number; readonly identity: FileIdentity } | null => {
    try {
      const fd = openSync(descriptorPath, "wx", 0o600);
      try {
        const stats = fstatSync(fd, { bigint: true });
        if (!stats.isFile() || stats.nlink !== 1n) {
          throw new Error("Claimed settlement recovery descriptor is not a unique regular file.");
        }
        return { fd, identity: { dev: stats.dev, ino: stats.ino } };
      } catch (error) {
        try {
          closeSync(fd);
        } catch {
          // Ignore close error on cleanup.
        }
        throw error;
      }
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? String((error as { code?: unknown }).code)
          : "";
      if (code === "EEXIST") {
        return null;
      }
      throw error;
    }
  };

  const firstAttempt = tryOpenExclusive();
  if (firstAttempt !== null) {
    return firstAttempt;
  }

  // Existing descriptor detected: inspect conservatively without mutating an active or uncertain owner.
  const existingStats = lstatSync(descriptorPath, { throwIfNoEntry: false, bigint: true });
  if (
    !existingStats ||
    !existingStats.isFile() ||
    existingStats.isSymbolicLink() ||
    existingStats.nlink !== 1n
  ) {
    throw new Error(
      `Another PaperForge instance owns or is initializing the settlement recovery descriptor at "${descriptorPath}" (uncertain non-regular state). Refusing conflicting live startup.`,
    );
  }

  let existingRaw: string;
  let parsedExisting: ExamSettlementAdminDescriptor;
  try {
    existingRaw = readFileSync(descriptorPath, "utf8");
    const parsed = AdminDescriptorSchema.safeParse(JSON.parse(existingRaw));
    if (!parsed.success) {
      throw new Error("invalid-schema");
    }
    parsedExisting = parsed.data;
  } catch {
    throw new Error(
      `Settlement recovery descriptor at "${descriptorPath}" already exists in an incomplete or unreadable state (another live server may be starting). Refusing conflicting live startup without modifying the descriptor.`,
    );
  }

  if (parsedExisting.pid === process.pid) {
    throw new Error(
      `Settlement recovery channel at "${descriptorPath}" is already owned by this process (PID ${process.pid}). Refusing conflicting live startup.`,
    );
  }

  if (!isProcessConfirmedDead(parsedExisting.pid)) {
    throw new Error(
      `Another live PaperForge server (PID ${parsedExisting.pid}) already owns the settlement recovery channel for DATA_DIR "${dataDirPath}". Refusing conflicting live startup so the existing server's settlement recovery channel is preserved.`,
    );
  }

  const portConfirmedRefused = await probeLoopbackPortConfirmedRefused(parsedExisting.port);
  if (!portConfirmedRefused) {
    throw new Error(
      `Existing settlement recovery descriptor at "${descriptorPath}" references PID ${parsedExisting.pid} whose loopback control port ${parsedExisting.port} did not confirm ECONNREFUSED. Treating as uncertain active instance and refusing takeover.`,
    );
  }

  // Confirmed stale (ESRCH + ECONNREFUSED): serialize reclamation through an exclusive lockfile
  // and re-verify exact file identity and raw contents before removing ONLY the confirmed-stale file.
  const reclaimLockPath = path.join(dataDirPath, RECLAIM_LOCK_FILE);
  let lockFd: number;
  try {
    lockFd = openSync(reclaimLockPath, "wx", 0o600);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code?: unknown }).code)
        : "";
    if (code === "EEXIST") {
      throw new Error(
        `Concurrent settlement recovery channel startup detected for DATA_DIR "${dataDirPath}". Refusing conflicting live startup.`,
        { cause: error },
      );
    }
    throw error;
  }

  try {
    const recheckedStats = lstatSync(descriptorPath, { throwIfNoEntry: false, bigint: true });
    if (
      !recheckedStats ||
      !recheckedStats.isFile() ||
      recheckedStats.isSymbolicLink() ||
      recheckedStats.dev !== existingStats.dev ||
      recheckedStats.ino !== existingStats.ino ||
      recheckedStats.size !== existingStats.size ||
      readFileSync(descriptorPath, "utf8") !== existingRaw
    ) {
      throw new Error(
        `Settlement recovery descriptor at "${descriptorPath}" changed during stale-ownership check. Refusing conflicting live startup.`,
      );
    }

    unlinkSync(descriptorPath);

    const reclaimed = tryOpenExclusive();
    if (reclaimed === null) {
      throw new Error(
        `Another PaperForge server claimed "${descriptorPath}" concurrently. Refusing conflicting live startup.`,
      );
    }
    return reclaimed;
  } finally {
    try {
      closeSync(lockFd);
    } catch {
      // Ignore lock close error.
    }
    try {
      unlinkSync(reclaimLockPath);
    } catch {
      // Best-effort reclaim lock cleanup.
    }
  }
}

function hardenAndVerifyClaimedDescriptorFile(
  fd: number,
  descriptorPath: string,
  identity: FileIdentity,
): void {
  if (process.platform === "win32") {
    const verifiedAcl = hardenAndVerifyWindowsDescriptorAcl(descriptorPath);
    assertWindowsAllowedPrincipals(verifiedAcl, "file", descriptorPath);
    const currentStats = lstatSync(descriptorPath, { bigint: true });
    if (
      !currentStats.isFile() ||
      currentStats.isSymbolicLink() ||
      currentStats.nlink !== 1n ||
      !sameFileIdentity(currentStats, identity)
    ) {
      throw new Error(
        `Operator admin descriptor "${descriptorPath}" changed identity during Windows DACL hardening; refusing to write bearer token.`,
      );
    }
    return;
  }

  fchmodSync(fd, 0o600);
  const stats = fstatSync(fd, { bigint: true });
  const currentUid = typeof process.getuid === "function" ? process.getuid() : null;
  if (
    !stats.isFile() ||
    stats.nlink !== 1n ||
    !sameFileIdentity(stats, identity) ||
    (Number(stats.mode) & 0o077) !== 0 ||
    (currentUid !== null && Number(stats.uid) !== currentUid)
  ) {
    throw new Error(
      `Operator admin descriptor "${descriptorPath}" failed POSIX owner-only 0o600 verification before token publication.`,
    );
  }
}

function removeOwnedDescriptorSafely(
  descriptorPath: string,
  identity: FileIdentity,
  expectedPid: number,
  expectedToken: string,
): void {
  try {
    const stats = lstatSync(descriptorPath, { throwIfNoEntry: false, bigint: true });
    if (!stats || !stats.isFile() || stats.isSymbolicLink() || !sameFileIdentity(stats, identity)) {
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
    // Best-effort cleanup on shutdown; never mask shutdown completion or disturb another owner.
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
 * single running `LiveExamGenerationController` instance with:
 * - Fail-closed location & file confidentiality enforcement BEFORE any bearer token is written
 *   (SID-based Windows DACL validation + protected owner-only DACL enforcement on Windows;
 *   strict owner-only `0o700`/`0o600` + parent-replacement checks on POSIX).
 * - Atomic exclusive ownership of `<dataDir>/exam-settlement-admin.json` (`O_CREAT | O_EXCL`),
 *   rejecting conflicting live launchers before accepting paid generation requests and handling
 *   stale descriptors conservatively (`ESRCH` + `ECONNREFUSED` + serialized identity check).
 * - Constant-time per-process 256-bit bearer token, loopback `Host`, `X-PaperForge-Admin-Intent`,
 *   browser-header rejection, and strict `{ attemptId }` body validation.
 */
export async function startExamSettlementAdminServer(options: {
  readonly dataDirPath: string;
  readonly controller: LiveExamGenerationController;
  readonly now?: () => Date;
}): Promise<ExamSettlementAdminServerHandle> {
  const now = options.now ?? (() => new Date());

  // 1. Validate directory confidentiality and replacement safety BEFORE creating any file or token.
  assertPrivateAdminDirectory(options.dataDirPath);
  const descriptorPath = path.join(options.dataDirPath, EXAM_SETTLEMENT_ADMIN_DESCRIPTOR_FILE);

  // 2. Atomically claim exclusive ownership of the 0-byte descriptor file (never overwriting an active owner).
  const claimed = await claimExclusiveDescriptorFd(options.dataDirPath, descriptorPath);
  let claimedFd: number | null = claimed.fd;
  let server: http.Server | null = null;

  try {
    // 3. Enforce & verify file-level confidentiality while the descriptor is still 0 bytes (zero token exposure).
    hardenAndVerifyClaimedDescriptorFile(claimedFd, descriptorPath, claimed.identity);

    // 4. Bind ephemeral loopback admin listener and generate bearer token only after ACLs are verified.
    const token = randomBytes(32).toString("hex");
    let boundPort = 0;

    server = http.createServer((req, res) => {
      void handleRequest(req, res);
    });

    async function handleRequest(
      req: http.IncomingMessage,
      res: http.ServerResponse,
    ): Promise<void> {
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

    const boundServer = server;
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        boundServer.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        boundServer.off("error", onError);
        resolve();
      };
      boundServer.once("error", onError);
      boundServer.once("listening", onListening);
      boundServer.listen(0, "127.0.0.1");
    });

    const address = boundServer.address() as AddressInfo | null;
    if (!address || typeof address.port !== "number" || address.port <= 0) {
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

    // 5. Publish bearer token into the already-claimed, already-hardened descriptor fd.
    writeFileSync(claimedFd, `${JSON.stringify(descriptor, null, 2)}\n`, "utf8");
    fsyncSync(claimedFd);
    closeSync(claimedFd);
    claimedFd = null;

    let closed = false;
    return {
      descriptorPath,
      descriptor,
      async close(): Promise<void> {
        if (closed) {
          return;
        }
        closed = true;
        removeOwnedDescriptorSafely(
          descriptorPath,
          claimed.identity,
          descriptor.pid,
          descriptor.token,
        );
        await new Promise<void>((resolve) => {
          boundServer.close(() => resolve());
          boundServer.closeAllConnections();
        });
      },
    };
  } catch (error) {
    if (claimedFd !== null) {
      try {
        closeSync(claimedFd);
      } catch {
        // Ignore close error on startup failure cleanup.
      }
    }
    removeClaimedFileIfMatching(descriptorPath, claimed.identity);
    if (server !== null) {
      const closingServer = server;
      await new Promise<void>((resolve) => {
        closingServer.close(() => resolve());
        closingServer.closeAllConnections();
      });
    }
    throw error;
  }
}
