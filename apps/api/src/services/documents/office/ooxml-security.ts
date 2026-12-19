import path from "node:path";
import {
  DOMParser,
  type Document as XmlDocument,
  type Element as XmlElement,
} from "@xmldom/xmldom";
import { Unzip, UnzipInflate, UnzipPassThrough } from "fflate";
import {
  DEC002_NATIVE_OFFICE_LIMITS,
  hasOle2CompoundSignature,
  hasZipLocalHeaderSignature,
  isOle2EncryptedOoxmlPackage,
  resolveNativeOfficeLimits,
  type NativeOfficeExtractionLimitOverrides,
  type NativeOfficeExtractionLimits,
} from "./limits.js";

export type OoxmlSecurityErrorCode =
  | "FILE_EMPTY"
  | "FILE_TOO_LARGE"
  | "CANCELLED"
  | "ENCRYPTED_OR_LEGACY_BINARY"
  | "ZIP_ENCRYPTED_ENTRY"
  | "UNSUPPORTED_FILE_TYPE"
  | "INVALID_ZIP_ARCHIVE"
  | "ZIP_ENTRY_LIMIT_EXCEEDED"
  | "ZIP_INVALID_OR_TRAVERSAL_PATH"
  | "ZIP_DUPLICATE_ENTRY_PATH"
  | "ZIP_ENTRY_DECOMPRESSED_LIMIT_EXCEEDED"
  | "ZIP_TOTAL_DECOMPRESSED_LIMIT_EXCEEDED"
  | "MISSING_REQUIRED_PART"
  | "XML_DTD_OR_ENTITY_FORBIDDEN"
  | "XML_MALFORMED"
  | "XML_TOO_LARGE"
  | "EXTRACTION_LIMIT_EXCEEDED";

export class OoxmlSecurityError extends Error {
  constructor(
    public readonly code: OoxmlSecurityErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "OoxmlSecurityError";
  }
}

export interface OoxmlRelationship {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly targetMode: "Internal" | "External";
  readonly resolvedPartPath: string | null;
}

export interface BoundedOoxmlPackage {
  readonly fileName: string;
  readonly fileSizeBytes: number;
  readonly entryCount: number;
  readonly totalDecompressedBytes: number;
  readonly entries: Map<string, Buffer>;
  readonly lowerPathToActualPath: Map<string, string>;
  readonly warnings: string[];
  readonly contentTypes: OoxmlContentTypes;
}

interface OoxmlContentTypes {
  readonly overrides: ReadonlyMap<string, string>;
  readonly defaults: ReadonlyMap<string, string>;
}

export interface DiscoveredOoxmlMainDocument {
  readonly format: "docx" | "pptx";
  readonly mainPartPath: string;
  readonly mainRelationshipId: string;
  readonly activeContentParts: readonly string[];
  readonly isMacroEnabledContentType: boolean;
}

export interface InspectedEmbeddedImage {
  readonly mimeType: string;
  readonly widthPx: number | null;
  readonly heightPx: number | null;
  readonly pixelCount: number | null;
  readonly supportedRasterFormat: boolean;
  readonly exceedsPixelLimit: boolean;
  readonly exceedsByteLimit: boolean;
  readonly extensionMatchesMagic: boolean;
  readonly warnings: readonly string[];
}

const STREAM_PUSH_CHUNK_BYTES = 8 * 1024;
const CONTENT_TYPES_PART = "[content_types].xml";
const CONTENT_TYPES_NAMESPACE = "http://schemas.openxmlformats.org/package/2006/content-types";
const PACKAGE_RELATIONSHIPS_NAMESPACE =
  "http://schemas.openxmlformats.org/package/2006/relationships";
export const OFFICE_RELATIONSHIPS_NAMESPACE =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const WORDPROCESSING_NAMESPACE =
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
export const PRESENTATION_NAMESPACE = "http://schemas.openxmlformats.org/presentationml/2006/main";
const DECORATIVE_NAMESPACE = "http://schemas.microsoft.com/office/drawing/2017/decorative";
const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";
const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".heic",
  ".heif",
  ".bmp",
  ".emf",
  ".wmf",
  ".svg",
  ".svgz",
  ".tif",
  ".tiff",
  ".ico",
  ".avif",
]);
const DOCX_MAIN_CONTENT_TYPE_MARKERS = [
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
  "application/vnd.ms-word.document.macroenabled.main+xml",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml",
  "application/vnd.ms-word.template.macroenabledtemplate.main+xml",
];
const PPTX_MAIN_CONTENT_TYPE_MARKERS = [
  "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
  "application/vnd.ms-powerpoint.presentation.macroenabled.main+xml",
  "application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml",
  "application/vnd.openxmlformats-officedocument.presentationml.template.main+xml",
];
const MACRO_OR_ACTIVE_CONTENT_TYPE_PATTERN =
  /macroenabled|vbaproject|activex|oleobject|ms-office\.activex/i;
const ACTIVE_CONTENT_PART_PATTERN =
  /(?:^|\/)(?:vbaproject\.bin|vbadata\.xml|activex\/[^/]+|customxml\/[^/]*activex[^/]*)$/i;
const EXTERNAL_URI_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Normalizes and validates a ZIP archive entry path.
 * Rejects empty paths, NUL bytes, backslashes, absolute paths, Windows drive prefixes, and `..` traversal.
 */
export function validateAndNormalizeZipEntryPath(rawPath: string): string {
  if (!rawPath || rawPath.length === 0) {
    throw new OoxmlSecurityError("ZIP_INVALID_OR_TRAVERSAL_PATH", "Empty ZIP entry path rejected.");
  }
  if (rawPath.includes("\0") || rawPath.includes("\\")) {
    throw new OoxmlSecurityError(
      "ZIP_INVALID_OR_TRAVERSAL_PATH",
      `Invalid characters (NUL or backslash) in ZIP entry path "${rawPath}".`,
    );
  }
  if (rawPath.startsWith("/") || /^[A-Za-z]:/.test(rawPath)) {
    throw new OoxmlSecurityError(
      "ZIP_INVALID_OR_TRAVERSAL_PATH",
      `Absolute path rejected in ZIP archive: "${rawPath}".`,
    );
  }
  const segments = rawPath.split("/");
  const cleanSegments: string[] = [];
  for (const seg of segments) {
    if (seg === "..") {
      throw new OoxmlSecurityError(
        "ZIP_INVALID_OR_TRAVERSAL_PATH",
        `Path traversal ("..") rejected in ZIP archive: "${rawPath}".`,
      );
    }
    if (seg === "." || seg === "") {
      continue;
    }
    cleanSegments.push(seg);
  }
  if (cleanSegments.length === 0) {
    throw new OoxmlSecurityError(
      "ZIP_INVALID_OR_TRAVERSAL_PATH",
      `ZIP entry path resolved to empty root: "${rawPath}".`,
    );
  }
  return cleanSegments.join("/");
}

/**
 * Resolves an internal OOXML OPC relationship Target relative to its owner part path
 * (e.g. owner `"word/document.xml"` + target `"media/image1.png"` -> `"word/media/image1.png"`).
 * Rejects any path escaping the package root or containing control/backslash characters.
 */
export function resolveOoxmlTargetPath(ownerPartPath: string, target: string): string {
  const withoutFragment = target.split("#")[0]?.trim() ?? "";
  if (
    !withoutFragment ||
    withoutFragment.includes("\\") ||
    withoutFragment.includes("\0") ||
    /^[A-Za-z]:/.test(withoutFragment)
  ) {
    throw new OoxmlSecurityError(
      "ZIP_INVALID_OR_TRAVERSAL_PATH",
      `Invalid OOXML relationship target "${target}" from "${ownerPartPath || "/"}".`,
    );
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(withoutFragment);
  } catch {
    throw new OoxmlSecurityError(
      "ZIP_INVALID_OR_TRAVERSAL_PATH",
      `Malformed percent-encoding in OOXML relationship target "${target}".`,
    );
  }
  if (decoded.includes("\\") || decoded.includes("\0") || /^[A-Za-z]:/.test(decoded)) {
    throw new OoxmlSecurityError(
      "ZIP_INVALID_OR_TRAVERSAL_PATH",
      `Invalid decoded OOXML relationship target "${target}".`,
    );
  }

  const baseDir =
    decoded.startsWith("/") || ownerPartPath.length === 0 ? "" : path.posix.dirname(ownerPartPath);
  const combined = decoded.startsWith("/")
    ? decoded.slice(1)
    : baseDir === "" || baseDir === "."
      ? decoded
      : `${baseDir}/${decoded}`;
  const normalized = path.posix.normalize(combined);
  if (
    normalized.startsWith("..") ||
    normalized.startsWith("/") ||
    normalized === "." ||
    normalized.length === 0
  ) {
    throw new OoxmlSecurityError(
      "ZIP_INVALID_OR_TRAVERSAL_PATH",
      `OOXML relationship target "${target}" from "${ownerPartPath || "/"}" escapes package root.`,
    );
  }
  return normalized;
}

/**
 * Looks up a package part by normalized path (case-insensitive per OPC convention,
 * returning the canonical archive path alongside the buffer).
 */
export function getPackageEntry(
  pkg: BoundedOoxmlPackage,
  partPath: string,
): { readonly path: string; readonly buffer: Buffer } | undefined {
  const direct = pkg.entries.get(partPath);
  if (direct !== undefined) {
    return { path: partPath, buffer: direct };
  }
  const actual = pkg.lowerPathToActualPath.get(partPath.toLowerCase());
  if (actual === undefined) {
    return undefined;
  }
  const buffer = pkg.entries.get(actual);
  return buffer !== undefined ? { path: actual, buffer } : undefined;
}

/**
 * Scans ZIP central-directory headers (when present) and opening local file header for
 * traditional ZIP encryption (general-purpose bit flag bit 0) without trusting advertised sizes.
 */
function hasEncryptedZipFlag(content: Uint8Array, maxEntriesToScan: number): boolean {
  if (content.byteLength >= 8 && (content[6]! & 0x01) !== 0) {
    return true;
  }
  // Scan backwards for EOCD signature (PK\x05\x06) within the max 64 KiB ZIP comment window.
  const minPos = Math.max(0, content.byteLength - 65_557);
  let eocdOffset = -1;
  for (let i = content.byteLength - 22; i >= minPos; i -= 1) {
    if (
      content[i] === 0x50 &&
      content[i + 1] === 0x4b &&
      content[i + 2] === 0x05 &&
      content[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    return false;
  }
  const view = new DataView(content.buffer, content.byteOffset, content.byteLength);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset === 0xffffffff || cdOffset >= content.byteLength) {
    return false;
  }
  let cursor = cdOffset;
  let scanned = 0;
  while (cursor + 46 <= content.byteLength && scanned < maxEntriesToScan + 1) {
    if (
      content[cursor] !== 0x50 ||
      content[cursor + 1] !== 0x4b ||
      content[cursor + 2] !== 0x01 ||
      content[cursor + 3] !== 0x02
    ) {
      break;
    }
    const flags = view.getUint16(cursor + 8, true);
    if ((flags & 0x01) !== 0) {
      return true;
    }
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const next = cursor + 46 + nameLen + extraLen + commentLen;
    if (next <= cursor) {
      break;
    }
    cursor = next;
    scanned += 1;
  }
  return false;
}

/**
 * Opens an untrusted OOXML binary buffer strictly in memory using streaming `fflate.Unzip`.
 *
 * Security & operational guarantees:
 * - Never writes archive entries onto the filesystem.
 * - Counts ACTUAL decompressed bytes chunk-by-chunk inside `file.ondata` (never trusting ZIP
 *   header uncompressed sizes) and throws synchronously on the exact chunk that exceeds either
 *   the classified entry limit or `maxTotalDecompressedBytes`, halting decompression immediately.
 * - Feeds 8 KiB compressed slices to bound single-push synchronous inflate work and check
 *   `AbortSignal` promptly.
 * - Counts all ZIP entries (including directory entries) against `maxZipEntries`, blocks path
 *   traversal/invalid characters, and rejects case-insensitive duplicate entry paths.
 * - Explicitly detects OLE2 encrypted OOXML / legacy binary `.doc`/`.ppt` and ZIP-encrypted entries.
 */
export function openBoundedOoxmlPackage(
  content: Uint8Array,
  fileName: string,
  limitOverrides?: NativeOfficeExtractionLimitOverrides,
  abortSignal?: AbortSignal,
): BoundedOoxmlPackage {
  const cfg: NativeOfficeExtractionLimits = resolveNativeOfficeLimits(limitOverrides);

  if (abortSignal?.aborted) {
    throw new OoxmlSecurityError("CANCELLED", "OOXML extraction cancelled before archive opening.");
  }
  if (content.byteLength === 0) {
    throw new OoxmlSecurityError("FILE_EMPTY", "Uploaded Office document is empty (0 bytes).");
  }
  if (content.byteLength > cfg.maxInputFileBytes) {
    throw new OoxmlSecurityError(
      "FILE_TOO_LARGE",
      `Uploaded Office document (${content.byteLength} bytes) exceeds the ${cfg.maxInputFileBytes}-byte limit.`,
    );
  }

  if (hasOle2CompoundSignature(content)) {
    const encrypted = isOle2EncryptedOoxmlPackage(content);
    throw new OoxmlSecurityError(
      "ENCRYPTED_OR_LEGACY_BINARY",
      encrypted
        ? "Password-protected or encrypted Office document detected; PaperForge cannot extract encrypted packages."
        : "Legacy binary Microsoft Office container (OLE2 .doc/.ppt) detected; upload a modern .docx file or export to PDF.",
    );
  }

  if (!hasZipLocalHeaderSignature(content)) {
    throw new OoxmlSecurityError(
      "INVALID_ZIP_ARCHIVE",
      "Uploaded file does not start with a valid ZIP/OOXML signature.",
    );
  }

  if (hasEncryptedZipFlag(content, cfg.maxZipEntries)) {
    throw new OoxmlSecurityError(
      "ZIP_ENCRYPTED_ENTRY",
      "Encrypted ZIP archive entries are not supported.",
    );
  }

  // The manifest may follow the parts it classifies. Read only that bounded entry first,
  // then enforce both name- and content-type-based bounds before retaining entry chunks.
  const manifest = readArchiveEntries(content, cfg, abortSignal);
  const manifestEntry = manifest.entries.get(
    manifest.lowerPathToActualPath.get(CONTENT_TYPES_PART) ?? "",
  );
  const contentTypes = manifestEntry
    ? readContentTypes(manifestEntry, cfg.maxXmlBytes)
    : { overrides: new Map<string, string>(), defaults: new Map<string, string>() };
  manifest.entries.clear();
  return {
    ...readArchiveEntries(content, cfg, abortSignal, contentTypes),
    fileName,
    fileSizeBytes: content.byteLength,
    contentTypes,
  };
}

function readArchiveEntries(
  content: Uint8Array,
  cfg: NativeOfficeExtractionLimits,
  abortSignal: AbortSignal | undefined,
  contentTypes?: OoxmlContentTypes,
): Omit<BoundedOoxmlPackage, "contentTypes" | "fileName" | "fileSizeBytes"> {
  const entries = new Map<string, Buffer>();
  const lowerPathToActualPath = new Map<string, string>();
  const warnings: string[] = [];
  let entryCount = 0;
  let totalActualBytes = 0;
  let fatalErr: OoxmlSecurityError | null = null;

  const failNow = (error: OoxmlSecurityError): never => {
    fatalErr = error;
    entries.clear();
    lowerPathToActualPath.clear();
    throw error;
  };

  const uz = new Unzip();
  uz.register(UnzipInflate);
  uz.register(UnzipPassThrough);

  uz.onfile = (file) => {
    if (fatalErr) {
      throw fatalErr;
    }
    if (abortSignal?.aborted) {
      failNow(new OoxmlSecurityError("CANCELLED", "OOXML archive extraction was cancelled."));
    }

    entryCount += 1;
    if (entryCount > cfg.maxZipEntries) {
      failNow(
        new OoxmlSecurityError(
          "ZIP_ENTRY_LIMIT_EXCEEDED",
          `ZIP archive exceeds maxZipEntries limit (${entryCount} > ${cfg.maxZipEntries}).`,
        ),
      );
    }

    const isDirectory = file.name.endsWith("/");
    const normalizedPath = validateAndNormalizeZipEntryPath(
      isDirectory ? file.name.replace(/\/+$/, "") : file.name,
    );
    const lowerKey = normalizedPath.toLowerCase();
    if (!contentTypes && (isDirectory || lowerKey !== CONTENT_TYPES_PART)) {
      return;
    }

    if (lowerPathToActualPath.has(lowerKey)) {
      failNow(
        new OoxmlSecurityError(
          "ZIP_DUPLICATE_ENTRY_PATH",
          `Duplicate ZIP entry path detected ("${normalizedPath}"); rejecting ambiguous archive.`,
        ),
      );
    }
    if (!isDirectory) {
      lowerPathToActualPath.set(lowerKey, normalizedPath);
    }

    const mediaType = contentTypes && getOoxmlContentType(contentTypes, lowerKey);
    const extension = path.posix.extname(lowerKey);
    const isXml =
      lowerKey.endsWith(".xml") ||
      lowerKey.endsWith(".rels") ||
      mediaType === "application/xml" ||
      mediaType === "text/xml" ||
      Boolean(mediaType && mediaType.endsWith("+xml"));
    const isImage =
      IMAGE_EXTENSIONS.has(extension) || Boolean(mediaType && mediaType.startsWith("image/"));

    const chunks: Buffer[] = [];
    let entryActualBytes = 0;

    file.ondata = (err, chunk, final) => {
      if (fatalErr) {
        throw fatalErr;
      }
      if (abortSignal?.aborted) {
        failNow(new OoxmlSecurityError("CANCELLED", "OOXML entry decompression was cancelled."));
      }
      if (err) {
        const fflateCode =
          typeof (err as { code?: unknown }).code === "number"
            ? (err as { code: number }).code
            : undefined;
        if (fflateCode === 13) {
          failNow(
            new OoxmlSecurityError(
              "ZIP_ENCRYPTED_ENTRY",
              `Unsupported or encrypted ZIP compression method in "${normalizedPath}".`,
            ),
          );
        }
        failNow(
          new OoxmlSecurityError(
            "INVALID_ZIP_ARCHIVE",
            `Corrupted compressed stream in "${normalizedPath}": ${err.message}`,
          ),
        );
      }
      if (chunk && chunk.byteLength > 0) {
        entryActualBytes += chunk.byteLength;
        totalActualBytes += chunk.byteLength;
        if (entryActualBytes > cfg.maxEntryDecompressedBytes) {
          failNow(
            new OoxmlSecurityError(
              "ZIP_ENTRY_DECOMPRESSED_LIMIT_EXCEEDED",
              `Entry "${normalizedPath}" actual decompressed bytes (${entryActualBytes}) exceed per-entry limit (${cfg.maxEntryDecompressedBytes}).`,
            ),
          );
        }
        if (isXml && entryActualBytes > cfg.maxXmlBytes) {
          failNow(
            new OoxmlSecurityError(
              "XML_TOO_LARGE",
              `XML part "${normalizedPath}" exceeds maxXmlBytes (${entryActualBytes} > ${cfg.maxXmlBytes}).`,
            ),
          );
        }
        if (isImage && entryActualBytes > cfg.maxImageBytes) {
          failNow(
            new OoxmlSecurityError(
              "ZIP_ENTRY_DECOMPRESSED_LIMIT_EXCEEDED",
              `Embedded image entry "${normalizedPath}" exceeds maxImageBytes (${entryActualBytes} > ${cfg.maxImageBytes}).`,
            ),
          );
        }
        if (totalActualBytes > cfg.maxTotalDecompressedBytes) {
          failNow(
            new OoxmlSecurityError(
              "ZIP_TOTAL_DECOMPRESSED_LIMIT_EXCEEDED",
              `Total actual decompressed bytes (${totalActualBytes}) exceed archive limit (${cfg.maxTotalDecompressedBytes}).`,
            ),
          );
        }
        if (!isDirectory) {
          chunks.push(Buffer.from(chunk));
        }
      }
      if (final && !isDirectory) {
        entries.set(normalizedPath, chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks));
      }
    };

    try {
      file.start();
    } catch (startErr) {
      if (startErr instanceof OoxmlSecurityError) {
        failNow(startErr);
      }
      failNow(
        new OoxmlSecurityError(
          "INVALID_ZIP_ARCHIVE",
          `Failed to start streaming inflate for "${normalizedPath}": ${startErr instanceof Error ? startErr.message : String(startErr)}`,
        ),
      );
    }
  };

  try {
    for (let offset = 0; offset < content.byteLength; offset += STREAM_PUSH_CHUNK_BYTES) {
      if (fatalErr) {
        throw fatalErr;
      }
      if (abortSignal?.aborted) {
        failNow(new OoxmlSecurityError("CANCELLED", "OOXML archive reading was cancelled."));
      }
      const end = Math.min(content.byteLength, offset + STREAM_PUSH_CHUNK_BYTES);
      const isFinal = end >= content.byteLength;
      uz.push(content.subarray(offset, end), isFinal);
    }
  } catch (err) {
    entries.clear();
    lowerPathToActualPath.clear();
    if (err instanceof OoxmlSecurityError) {
      throw err;
    }
    if (fatalErr) {
      throw fatalErr;
    }
    throw new OoxmlSecurityError(
      "INVALID_ZIP_ARCHIVE",
      `Invalid or truncated ZIP archive: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (fatalErr) {
    entries.clear();
    lowerPathToActualPath.clear();
    throw fatalErr;
  }

  if (contentTypes && entries.size === 0) {
    throw new OoxmlSecurityError(
      "INVALID_ZIP_ARCHIVE",
      "ZIP archive contains zero valid file entries.",
    );
  }

  // Ensure every registered file entry actually finished streaming (guards truncated archives).
  if (entries.size !== lowerPathToActualPath.size) {
    entries.clear();
    lowerPathToActualPath.clear();
    throw new OoxmlSecurityError(
      "INVALID_ZIP_ARCHIVE",
      "ZIP archive ended before all entries completed decompression.",
    );
  }

  return {
    entryCount,
    totalDecompressedBytes: totalActualBytes,
    entries,
    lowerPathToActualPath,
    warnings,
  };
}

/**
 * Strictly parses an OOXML XML part using `@xmldom/xmldom@0.9.12`.
 * - Enforces `maxXmlBytes` (15 MiB default) on EVERY parsed XML part.
 * - Decodes UTF-8 strictly (`fatal: true`).
 * - Rejects DOCTYPE, ENTITY, ELEMENT, and ATTLIST declarations before DOM construction (XXE / Billion Laughs).
 * - Rejects malformed XML via strict `onError` callback.
 */
export function parseSafeXml(
  xmlBuffer: Uint8Array,
  partPath: string,
  maxXmlBytes: number = DEC002_NATIVE_OFFICE_LIMITS.maxXmlBytes,
): XmlDocument {
  if (xmlBuffer.byteLength > maxXmlBytes) {
    throw new OoxmlSecurityError(
      "XML_TOO_LARGE",
      `XML part "${partPath}" exceeds maxXmlBytes (${xmlBuffer.byteLength} > ${maxXmlBytes}).`,
    );
  }

  let xmlText: string;
  try {
    xmlText = new TextDecoder("utf-8", { fatal: true }).decode(xmlBuffer).replace(/^\uFEFF/, "");
  } catch {
    throw new OoxmlSecurityError(
      "XML_MALFORMED",
      `XML part "${partPath}" contains invalid UTF-8 bytes.`,
    );
  }

  if (xmlText.trim().length === 0) {
    throw new OoxmlSecurityError("XML_MALFORMED", `XML part "${partPath}" is empty.`);
  }

  if (/<!\s*(DOCTYPE|ENTITY|ELEMENT|ATTLIST)\b/i.test(xmlText)) {
    throw new OoxmlSecurityError(
      "XML_DTD_OR_ENTITY_FORBIDDEN",
      `Forbidden DTD or XML entity declaration detected in "${partPath}".`,
    );
  }

  const parseErrors: string[] = [];
  const parser = new DOMParser({
    onError: (level, msg) => {
      if (level === "error" || level === "fatalError") {
        parseErrors.push(`${level}: ${String(msg)}`);
      }
    },
  });

  let doc: XmlDocument;
  try {
    doc = parser.parseFromString(xmlText, "application/xml");
  } catch (err) {
    throw new OoxmlSecurityError(
      "XML_MALFORMED",
      `Malformed XML in "${partPath}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (parseErrors.length > 0 || !doc || !doc.documentElement) {
    throw new OoxmlSecurityError(
      "XML_MALFORMED",
      `Malformed XML in "${partPath}": ${parseErrors.join("; ") || "missing root documentElement"}`,
    );
  }

  return doc;
}

/**
 * Parses an OOXML `.rels` part under the `maxXmlBytes` limit, blocking external targets
 * (never triggering network requests) and validating all internal target paths.
 */
export function parseOoxmlRelationships(
  pkg: BoundedOoxmlPackage,
  ownerPartPath: string,
  relsPartPath: string,
  maxXmlBytes: number,
  warningsOut: string[],
): Map<string, OoxmlRelationship> {
  const map = new Map<string, OoxmlRelationship>();
  const entry = getPackageEntry(pkg, relsPartPath);
  if (!entry) {
    return map;
  }

  const doc = parseSafeXml(entry.buffer, entry.path, maxXmlBytes);
  const root = doc.documentElement;
  if (!isOoxmlElement(root, PACKAGE_RELATIONSHIPS_NAMESPACE, "Relationships")) {
    warningsOut.push(`Unsupported relationship part "${entry.path}" was ignored.`);
    return map;
  }
  const relEls = getDirectChildElements(root, "Relationship").filter(
    (el) => el.namespaceURI === PACKAGE_RELATIONSHIPS_NAMESPACE,
  );
  const seenIds = new Set<string>();

  for (const el of relEls) {
    const id = el.getAttribute("Id")?.trim() ?? "";
    const type = el.getAttribute("Type")?.trim() ?? "";
    const target = el.getAttribute("Target")?.trim() ?? "";
    const rawMode = el.getAttribute("TargetMode")?.trim() ?? "Internal";
    if (!id) {
      continue;
    }
    if (seenIds.has(id)) {
      warningsOut.push(`Ambiguous duplicate relationship (${id}) in "${entry.path}" was ignored.`);
      map.delete(id);
      continue;
    }
    seenIds.add(id);
    if (rawMode !== "Internal" && rawMode !== "External") {
      warningsOut.push(`Unsupported target mode for relationship (${id}) in "${entry.path}".`);
      continue;
    }

    const isExternal = rawMode === "External" || EXTERNAL_URI_SCHEME_PATTERN.test(target);
    if (isExternal) {
      warningsOut.push(
        `External document relationship (${id}) in "${entry.path}" was ignored and never fetched.`,
      );
      map.set(id, {
        id,
        type,
        target,
        targetMode: "External",
        resolvedPartPath: null,
      });
      continue;
    }

    let resolved: string | null = null;
    try {
      const normalized = resolveOoxmlTargetPath(ownerPartPath, target);
      resolved = pkg.lowerPathToActualPath.get(normalized.toLowerCase()) ?? normalized;
    } catch (err) {
      warningsOut.push(
        `Rejected invalid internal relationship (${id}) in "${entry.path}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    map.set(id, {
      id,
      type,
      target,
      targetMode: "Internal",
      resolvedPartPath: resolved,
    });
  }

  return map;
}

/**
 * Derives the standard OPC `.rels` path for a given part path
 * (e.g. `"word/document.xml"` -> `"word/_rels/document.xml.rels"`).
 */
export function buildPartRelsPath(partPath: string): string {
  const dir = path.posix.dirname(partPath);
  const base = path.posix.basename(partPath);
  return dir === "." || dir === "" ? `_rels/${base}.rels` : `${dir}/_rels/${base}.rels`;
}

function readContentTypes(content: Buffer, maxXmlBytes: number): OoxmlContentTypes {
  const root = parseSafeXml(content, "[Content_Types].xml", maxXmlBytes).documentElement;
  if (!isOoxmlElement(root, CONTENT_TYPES_NAMESPACE, "Types")) {
    throw new OoxmlSecurityError(
      "XML_MALFORMED",
      "OOXML content type manifest has an invalid root.",
    );
  }
  const overrides = new Map<string, string>();
  const defaults = new Map<string, string>();
  for (const entry of getDirectChildElements(root)) {
    if (entry.namespaceURI !== CONTENT_TYPES_NAMESPACE) {
      continue;
    }
    const contentType = entry.getAttribute("ContentType")?.trim().toLowerCase();
    if (!contentType) {
      continue;
    }
    const isOverride = entry.localName === "Override";
    if (!isOverride && entry.localName !== "Default") {
      continue;
    }
    const key = entry
      .getAttribute(isOverride ? "PartName" : "Extension")
      ?.trim()
      .replace(/^\/+/, "")
      .toLowerCase();
    if (!key) {
      continue;
    }
    const types = isOverride ? overrides : defaults;
    if (types.has(key) && types.get(key) !== contentType) {
      throw new OoxmlSecurityError(
        "XML_MALFORMED",
        `Conflicting OOXML content types for "${key}".`,
      );
    }
    types.set(key, contentType);
  }
  return { overrides, defaults };
}

export function getOoxmlContentType(
  types: OoxmlContentTypes,
  partPath: string,
): string | undefined {
  const key = partPath.toLowerCase();
  const extension = path.posix.extname(key).slice(1);
  return types.overrides.get(key) ?? types.defaults.get(extension);
}

/**
 * Validates `[Content_Types].xml`, inspects active/macro content indicators without executing
 * them, and discovers the main document part strictly via `_rels/.rels` `officeDocument`
 * relationship resolution.
 */
export function discoverOoxmlMainDocument(
  pkg: BoundedOoxmlPackage,
  expectedFormat: "docx" | "pptx",
  maxXmlBytes: number,
  warningsOut: string[],
): DiscoveredOoxmlMainDocument {
  const contentTypesEntry = getPackageEntry(pkg, "[Content_Types].xml");
  if (!contentTypesEntry) {
    throw new OoxmlSecurityError(
      "MISSING_REQUIRED_PART",
      'ZIP archive is missing required OOXML manifest "[Content_Types].xml".',
    );
  }
  const { overrides, defaults } = pkg.contentTypes;
  const isMacroEnabledContentType = [...overrides.values(), ...defaults.values()].some((type) =>
    MACRO_OR_ACTIVE_CONTENT_TYPE_PATTERN.test(type),
  );

  const rootRelsEntry = getPackageEntry(pkg, "_rels/.rels");
  if (!rootRelsEntry) {
    throw new OoxmlSecurityError(
      "MISSING_REQUIRED_PART",
      'OOXML package is missing required root relationships part "_rels/.rels".',
    );
  }
  const rootRels = parseOoxmlRelationships(pkg, "", rootRelsEntry.path, maxXmlBytes, warningsOut);

  const mainRelationships = [...rootRels.values()].filter((rel) =>
    isOfficeRelationshipType(rel.type, "officeDocument"),
  );
  if (
    [...rootRels.values()].some(
      (rel) =>
        rel.type === "http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument",
    )
  ) {
    throw new OoxmlSecurityError(
      "UNSUPPORTED_FILE_TYPE",
      "Strict OOXML main documents are unsupported.",
    );
  }
  if (mainRelationships.length > 1) {
    throw new OoxmlSecurityError(
      "XML_MALFORMED",
      "OOXML package declares multiple main Office parts.",
    );
  }
  const mainRel = mainRelationships[0];

  if (!mainRel) {
    throw new OoxmlSecurityError(
      "MISSING_REQUIRED_PART",
      'OOXML root relationships ("_rels/.rels") do not declare an officeDocument main part.',
    );
  }
  if (mainRel.targetMode === "External" || !mainRel.resolvedPartPath) {
    throw new OoxmlSecurityError(
      "ZIP_INVALID_OR_TRAVERSAL_PATH",
      "OOXML officeDocument main relationship must resolve to a valid internal package part.",
    );
  }

  const mainEntry = getPackageEntry(pkg, mainRel.resolvedPartPath);
  if (!mainEntry) {
    throw new OoxmlSecurityError(
      "MISSING_REQUIRED_PART",
      `OOXML main document part "${mainRel.resolvedPartPath}" referenced by "_rels/.rels" is missing from the archive.`,
    );
  }

  const contentType = getOoxmlContentType(pkg.contentTypes, mainEntry.path);
  const mainOverrideType =
    contentType === "application/xml" || contentType === "text/xml" ? undefined : contentType;
  if (expectedFormat === "docx") {
    const looksPptx =
      mainOverrideType !== undefined && PPTX_MAIN_CONTENT_TYPE_MARKERS.includes(mainOverrideType);
    if (looksPptx) {
      throw new OoxmlSecurityError(
        "UNSUPPORTED_FILE_TYPE",
        "Uploaded OOXML package is a PowerPoint presentation rather than a DOCX document.",
      );
    }
    if (
      mainOverrideType !== undefined &&
      !DOCX_MAIN_CONTENT_TYPE_MARKERS.includes(mainOverrideType)
    ) {
      throw new OoxmlSecurityError(
        "UNSUPPORTED_FILE_TYPE",
        `Uploaded OOXML main part content type ("${mainOverrideType}") is not a supported DOCX document.`,
      );
    }
    if (mainOverrideType === undefined) {
      // Allow minimal packages whose [Content_Types].xml only defines Default .xml if main XML root is w:document
      const lowerMain = mainEntry.path.toLowerCase();
      if (lowerMain.startsWith("ppt/") || lowerMain.startsWith("xl/")) {
        throw new OoxmlSecurityError(
          "UNSUPPORTED_FILE_TYPE",
          `Uploaded OOXML package main part ("${mainEntry.path}") is not a Word document.`,
        );
      }
    }
  } else {
    const looksDocx =
      mainOverrideType !== undefined && DOCX_MAIN_CONTENT_TYPE_MARKERS.includes(mainOverrideType);
    if (looksDocx) {
      throw new OoxmlSecurityError(
        "UNSUPPORTED_FILE_TYPE",
        "Uploaded OOXML package is a Word document rather than a PPTX presentation.",
      );
    }
    if (
      mainOverrideType !== undefined &&
      !PPTX_MAIN_CONTENT_TYPE_MARKERS.includes(mainOverrideType)
    ) {
      throw new OoxmlSecurityError(
        "UNSUPPORTED_FILE_TYPE",
        `Uploaded OOXML main part content type ("${mainOverrideType}") is not a supported PPTX presentation.`,
      );
    }
  }

  const activeContentParts: string[] = [];
  for (const partPath of pkg.entries.keys()) {
    if (ACTIVE_CONTENT_PART_PATTERN.test(partPath)) {
      activeContentParts.push(partPath);
    }
  }
  activeContentParts.sort();

  return {
    format: expectedFormat,
    mainPartPath: mainEntry.path,
    mainRelationshipId: mainRel.id,
    activeContentParts,
    isMacroEnabledContentType,
  };
}

/**
 * Inspects embedded binary media headers strictly from magic bytes (never trusting archive
 * extensions alone) and enforces `maxImageBytes` (10 MiB) and `maxImagePixels` (16 MP) without
 * decoding full pixel buffers.
 */
export function inspectEmbeddedImageBytes(
  buf: Uint8Array,
  mediaPartPath: string,
  limits: Pick<
    NativeOfficeExtractionLimits,
    "maxImageBytes" | "maxImagePixels"
  > = DEC002_NATIVE_OFFICE_LIMITS,
): InspectedEmbeddedImage {
  const data = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  const ext = path.posix.extname(mediaPartPath).toLowerCase();
  const warnings: string[] = [];

  let mimeType = "application/octet-stream";
  let widthPx: number | null = null;
  let heightPx: number | null = null;
  let supportedRasterFormat = false;

  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    mimeType = "image/png";
    if (
      data.length >= 33 &&
      data.readUInt32BE(8) === 13 &&
      data.toString("ascii", 12, 16) === "IHDR"
    ) {
      widthPx = data.readUInt32BE(16);
      heightPx = data.readUInt32BE(20);
    }
    supportedRasterFormat = true;
  } else if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    mimeType = "image/jpeg";
    supportedRasterFormat = true;
    let i = 2;
    while (i + 9 < data.length) {
      if (data[i] !== 0xff) break;
      const marker = data[i + 1]!;
      if (marker === 0xd9 || marker === 0xda) break;
      const len = data.readUInt16BE(i + 2);
      if (len < 2 || i + 2 + len > data.length) break;
      if (
        len >= 8 &&
        ((marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf))
      ) {
        heightPx = data.readUInt16BE(i + 5);
        widthPx = data.readUInt16BE(i + 7);
        break;
      }
      i += 2 + len;
    }
  } else if (
    data.length >= 10 &&
    (data.subarray(0, 6).toString("ascii") === "GIF87a" ||
      data.subarray(0, 6).toString("ascii") === "GIF89a")
  ) {
    mimeType = "image/gif";
    widthPx = data.readUInt16LE(6);
    heightPx = data.readUInt16LE(8);
    supportedRasterFormat = true;
  } else if (
    data.length >= 20 &&
    data.subarray(0, 4).toString("ascii") === "RIFF" &&
    data.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    mimeType = "image/webp";
    supportedRasterFormat = true;
    const chunk = data.subarray(12, 16).toString("ascii");
    const declaredChunkBytes = data.readUInt32LE(16);
    const completeChunk = data.byteLength >= 20 + declaredChunkBytes;
    if (completeChunk && chunk === "VP8X" && declaredChunkBytes === 10) {
      widthPx = 1 + (data[24]! | (data[25]! << 8) | (data[26]! << 16));
      heightPx = 1 + (data[27]! | (data[28]! << 8) | (data[29]! << 16));
    } else if (
      chunk === "VP8 " &&
      completeChunk &&
      declaredChunkBytes >= 10 &&
      data[23] === 0x9d &&
      data[24] === 0x01 &&
      data[25] === 0x2a
    ) {
      widthPx = data.readUInt16LE(26) & 0x3fff;
      heightPx = data.readUInt16LE(28) & 0x3fff;
    } else if (completeChunk && chunk === "VP8L" && declaredChunkBytes >= 5 && data[20] === 0x2f) {
      const b0 = data[21]!;
      const b1 = data[22]!;
      const b2 = data[23]!;
      const b3 = data[24]!;
      widthPx = 1 + (((b1 & 0x3f) << 8) | b0);
      heightPx = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    }
  } else if (
    data.length >= 12 &&
    data.subarray(4, 8).toString("ascii") === "ftyp" &&
    ["heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(
      data.subarray(8, 12).toString("ascii"),
    )
  ) {
    const brand = data.subarray(8, 12).toString("ascii");
    mimeType = brand === "mif1" || brand === "msf1" ? "image/heif" : "image/heic";
    supportedRasterFormat = true;
  } else if (data.length >= 26 && data[0] === 0x42 && data[1] === 0x4d) {
    mimeType = "image/bmp";
    widthPx = data.readInt32LE(18);
    heightPx = Math.abs(data.readInt32LE(22));
    supportedRasterFormat = false;
  } else if (
    data.length >= 44 &&
    data.readUInt32LE(0) === 1 &&
    data.readUInt32LE(40) === 0x464d4520
  ) {
    mimeType = "image/x-emf";
    supportedRasterFormat = false;
  } else if (data.length >= 4 && data.readUInt32LE(0) === 0x9ac6cdd7) {
    mimeType = "image/x-wmf";
    supportedRasterFormat = false;
  } else if (data.subarray(0, Math.min(data.length, 256)).toString("utf8").includes("<svg")) {
    mimeType = "image/svg+xml";
    supportedRasterFormat = false;
  } else if (
    data.length >= 4 &&
    ((data[0] === 0x49 && data[1] === 0x49 && data[2] === 0x2a && data[3] === 0x00) ||
      (data[0] === 0x4d && data[1] === 0x4d && data[2] === 0x00 && data[3] === 0x2a))
  ) {
    mimeType = "image/tiff";
    supportedRasterFormat = false;
  } else {
    warnings.push(`Unrecognized binary media header in "${mediaPartPath}".`);
  }

  const expectedExtByMime: Record<string, readonly string[]> = {
    "image/png": [".png"],
    "image/jpeg": [".jpg", ".jpeg"],
    "image/gif": [".gif"],
    "image/webp": [".webp"],
    "image/heic": [".heic"],
    "image/heif": [".heif"],
    "image/bmp": [".bmp"],
    "image/x-emf": [".emf"],
    "image/x-wmf": [".wmf"],
    "image/svg+xml": [".svg"],
    "image/tiff": [".tif", ".tiff"],
  };
  const allowedExts = expectedExtByMime[mimeType];
  const extensionMatchesMagic = allowedExts ? allowedExts.includes(ext) : false;
  if (allowedExts && !extensionMatchesMagic) {
    warnings.push(
      `Embedded media extension "${ext || "(none)"}" does not match verified media format "${mimeType}" in "${mediaPartPath}".`,
    );
  }

  const pixelCount =
    widthPx !== null && heightPx !== null && widthPx > 0 && heightPx > 0
      ? widthPx * heightPx
      : null;
  const exceedsPixelLimit = pixelCount !== null && pixelCount > limits.maxImagePixels;
  const exceedsByteLimit = data.byteLength > limits.maxImageBytes;

  if (supportedRasterFormat && pixelCount === null) {
    warnings.push(
      `Embedded image "${mediaPartPath}" has unverifiable dimensions; its pixel limit could not be checked.`,
    );
  }
  if (exceedsPixelLimit) {
    warnings.push(
      `Embedded image "${mediaPartPath}" exceeds the 16-megapixel limit (${widthPx}x${heightPx} = ${pixelCount} px).`,
    );
  }
  if (exceedsByteLimit) {
    warnings.push(
      `Embedded image "${mediaPartPath}" exceeds the 10 MiB limit (${data.byteLength} bytes).`,
    );
  }

  return {
    mimeType,
    widthPx,
    heightPx,
    pixelCount,
    supportedRasterFormat:
      supportedRasterFormat && pixelCount !== null && !exceedsPixelLimit && !exceedsByteLimit,
    exceedsPixelLimit,
    exceedsByteLimit,
    extensionMatchesMagic,
    warnings,
  };
}

export function isOoxmlElement(el: XmlElement | null, namespace: string, name: string): boolean {
  return el?.namespaceURI === namespace && el.localName === name;
}

export function isOfficeRelationshipType(type: string, name: string): boolean {
  return type === `${OFFICE_RELATIONSHIPS_NAMESPACE}/${name}`;
}

export function isOfficeImageDecorative(el: XmlElement): boolean {
  return getElementsByLocalName(el, "decorative").some((declaration) => {
    const value = declaration.getAttribute("val");
    return declaration.namespaceURI === DECORATIVE_NAMESPACE && (value === "1" || value === "true");
  });
}

export function hasXmlSpacePreserve(el: XmlElement): boolean {
  let candidate: XmlElement | null = el;
  while (candidate) {
    const value = candidate.getAttributeNS(XML_NAMESPACE, "space");
    if (value === "preserve" || value === "default") return value === "preserve";
    const parentNode: XmlElement["parentNode"] = candidate.parentNode;
    candidate = parentNode?.nodeType === 1 ? (parentNode as XmlElement) : null;
  }
  return false;
}

interface XmlNodeLike {
  readonly nodeType: number;
  readonly childNodes?: { readonly length: number; item(index: number): unknown } | null;
}

/**
 * Namespace-safe recursive XML element lookup by `localName`.
 */
export function getElementsByLocalName(
  root: XmlElement | XmlDocument | null,
  localName: string,
): XmlElement[] {
  if (!root) {
    return [];
  }
  const results: XmlElement[] = [];
  const visit = (node: XmlNodeLike | null) => {
    if (!node) {
      return;
    }
    if (node.nodeType === 1) {
      const el = node as unknown as XmlElement;
      const ln = el.localName || el.nodeName.split(":").pop();
      if (ln === localName) {
        results.push(el);
      }
    }
    const children = node.childNodes;
    if (children) {
      for (let i = 0; i < children.length; i += 1) {
        visit(children.item(i) as XmlNodeLike | null);
      }
    }
  };
  visit(root as unknown as XmlNodeLike);
  return results;
}

/**
 * Namespace-safe direct child element traversal.
 */
export function getDirectChildElements(el: XmlElement | null, localName?: string): XmlElement[] {
  if (!el || !el.childNodes) {
    return [];
  }
  const results: XmlElement[] = [];
  for (let i = 0; i < el.childNodes.length; i += 1) {
    const child = el.childNodes.item(i);
    if (child && child.nodeType === 1) {
      const childEl = child as XmlElement;
      const ln = childEl.localName || childEl.nodeName.split(":").pop();
      if (!localName || ln === localName) {
        results.push(childEl);
      }
    }
  }
  return results;
}

/**
 * Namespace-safe attribute lookup by `localName` (optionally requiring a namespace prefix).
 */
export function getAttrByLocalName(
  el: XmlElement | null,
  localName: string,
  requirePrefixed = false,
): string | null {
  if (!el || !el.attributes) {
    return null;
  }
  for (let i = 0; i < el.attributes.length; i += 1) {
    const attr = el.attributes.item(i);
    if (!attr) {
      continue;
    }
    const ln = attr.localName || attr.name.split(":").pop();
    if (ln !== localName) {
      continue;
    }
    if (requirePrefixed && !attr.prefix && !attr.name.includes(":")) {
      continue;
    }
    return attr.value;
  }
  return null;
}
