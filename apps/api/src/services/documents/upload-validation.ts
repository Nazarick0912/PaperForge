import type { SourceDocumentFormat } from "@paperforge/shared";
import {
  DEC002_NATIVE_PDF_LIMITS,
  hasOle2CompoundSignature,
  hasPdfFileSignature,
  hasZipLocalHeaderSignature,
  isOle2EncryptedOoxmlPackage,
  type DocumentExtractionInput,
} from "./index.js";

export const MAX_MULTIPART_BYTES = 26 * 1024 * 1024;
const MAX_PART_HEADERS = 8 * 1024;
const MAX_FILENAME_BYTES = 255;
const DOCX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

export class DocumentUploadError extends Error {
  constructor(
    readonly status: 400 | 413 | 415,
    message: string,
  ) {
    super(message);
  }
}

/** Backward-compatible alias for existing PDF upload error callers. */
export const PdfUploadError = DocumentUploadError;

function oversized(): DocumentUploadError {
  return new DocumentUploadError(
    413,
    "The upload exceeds the 25 MiB file or 26 MiB request limit.",
  );
}

function malformed(): DocumentUploadError {
  return new DocumentUploadError(400, 'Send exactly one nonempty file field named "file".');
}

async function readBounded(request: Request, signal: AbortSignal): Promise<Buffer> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    if (!/^\d+$/.test(declared)) throw malformed();
    if (Number(declared) > MAX_MULTIPART_BYTES) throw oversized();
  }
  if (!request.body) throw malformed();

  const reader = request.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  let bytes = Buffer.allocUnsafe(16 * 1024);
  let length = 0;
  try {
    signal.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      const next = length + value.byteLength;
      if (next > MAX_MULTIPART_BYTES) throw oversized();
      if (next > bytes.length) {
        const larger = Buffer.allocUnsafe(
          Math.min(MAX_MULTIPART_BYTES, Math.max(next, bytes.length * 2)),
        );
        bytes.copy(larger, 0, 0, length);
        bytes = larger;
      }
      bytes.set(value, length);
      length = next;
    }
    if (declared !== null && Number(declared) !== length) throw malformed();
    return bytes.subarray(0, length);
  } catch (error) {
    cancel();
    if (error instanceof DocumentUploadError) throw error;
    throw new DocumentUploadError(400, "The document upload was interrupted or incomplete.");
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

function readPartHeaders(bytes: Buffer): {
  readonly fileName: string;
  readonly format: SourceDocumentFormat;
} {
  let rawHeaders: string;
  try {
    rawHeaders = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw malformed();
  }
  const headers = new Map<string, string>();
  for (const line of rawHeaders.split("\r\n")) {
    const match = /^(content-disposition|content-type):[ \t]*([^\r\n]+)$/i.exec(line);
    if (!match || headers.has(match[1]!.toLowerCase())) throw malformed();
    headers.set(match[1]!.toLowerCase(), match[2]!.trim());
  }
  const disposition = headers.get("content-disposition") ?? "";
  const prefix = /^form-data(?=[ \t]*;)/i.exec(disposition);
  if (!prefix) throw malformed();
  const parameter =
    /[ \t]*;[ \t]*(name|filename)[ \t]*=[ \t]*(?:"([^"\r\n]*)"|([!#$%&'*+.^_`|~0-9a-z-]+))/iy;
  const values = new Map<string, string>();
  let cursor = prefix[0].length;
  while (cursor < disposition.length) {
    parameter.lastIndex = cursor;
    const match = parameter.exec(disposition);
    if (!match) throw malformed();
    const key = match[1]!.toLowerCase();
    if (values.has(key)) throw malformed();
    values.set(key, match[2] ?? match[3]!);
    cursor = parameter.lastIndex;
  }
  if (values.get("name") !== "file") throw malformed();
  const filename = values.get("filename");
  if (
    !filename?.trim() ||
    Buffer.byteLength(filename) > MAX_FILENAME_BYTES ||
    Array.from(filename).some((char) => char.charCodeAt(0) <= 31 || char.charCodeAt(0) === 127) ||
    filename.includes("/") ||
    filename.includes("\\")
  )
    throw malformed();

  const rawMime = headers.get("content-type")?.toLowerCase();
  const mime = rawMime?.split(";")[0]?.trim();

  if (/\.pdf$/i.test(filename)) {
    if (mime && mime !== "application/pdf" && mime !== "application/octet-stream") {
      throw new DocumentUploadError(415, "Only PDF, DOCX, and PPTX files are supported.");
    }
    return { fileName: filename, format: "pdf" };
  }

  if (/\.docx$/i.test(filename)) {
    if (mime && mime !== DOCX_MIME_TYPE && mime !== "application/octet-stream") {
      throw new DocumentUploadError(415, "Only PDF, DOCX, and PPTX files are supported.");
    }
    return { fileName: filename, format: "docx" };
  }

  if (/\.pptx$/i.test(filename)) {
    if (mime && mime !== PPTX_MIME_TYPE && mime !== "application/octet-stream") {
      throw new DocumentUploadError(415, "Only PDF, DOCX, and PPTX files are supported.");
    }
    return { fileName: filename, format: "pptx" };
  }

  throw new DocumentUploadError(415, "Only PDF, DOCX, and PPTX files are supported.");
}

/** The supported multipart profile has one part and no preamble, epilogue or transfer encoding. */
export async function readDocumentUpload(
  request: Request,
  signal: AbortSignal,
): Promise<DocumentExtractionInput> {
  const type = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data(?:[ \t]*;|$)/i.test(type)) {
    throw new DocumentUploadError(415, "Use multipart/form-data for document uploads.");
  }
  const match =
    /^multipart\/form-data[ \t]*;[ \t]*boundary[ \t]*=[ \t]*(?:"([0-9A-Za-z'()+_,./:=?-]{1,70})"|([0-9A-Za-z'+_.-]{1,70}))[ \t]*$/i.exec(
      type,
    );
  const boundary = match?.[1] ?? match?.[2];
  if (!boundary || request.headers.has("content-encoding")) throw malformed();

  const bytes = await readBounded(request, signal);
  const opening = Buffer.from("--" + boundary + "\r\n");
  if (!bytes.subarray(0, opening.length).equals(opening)) throw malformed();
  const headerEnd = bytes
    .subarray(0, opening.length + MAX_PART_HEADERS + 4)
    .indexOf("\r\n\r\n", opening.length);
  if (headerEnd < 0) throw malformed();
  const { fileName, format } = readPartHeaders(bytes.subarray(opening.length, headerEnd));

  const start = headerEnd + 4;
  const delimiter = Buffer.from("\r\n--" + boundary);
  let end = bytes.indexOf(delimiter, start);
  while (end !== -1) {
    const suffixOffset = end + delimiter.length;
    const suffix = bytes.subarray(suffixOffset, suffixOffset + 2).toString("latin1");
    if (suffix === "\r\n") throw malformed();
    if (suffix === "--") {
      const tail = bytes.subarray(suffixOffset + 2);
      if (tail.length !== 0 && !tail.equals(Buffer.from("\r\n"))) throw malformed();
      const content = bytes.subarray(start, end);
      if (content.length > DEC002_NATIVE_PDF_LIMITS.maxInputFileBytes) throw oversized();
      if (!content.length) throw malformed();
      if (format === "pdf") {
        if (!hasPdfFileSignature(content)) {
          throw new DocumentUploadError(400, "The file has no valid PDF signature.");
        }
        return { fileName, format: "pdf", content };
      }

      if (hasOle2CompoundSignature(content)) {
        const encrypted = isOle2EncryptedOoxmlPackage(content);
        const upperFormat = format.toUpperCase();
        throw new DocumentUploadError(
          400,
          encrypted
            ? `Encrypted or password-protected ${upperFormat} files are not supported.`
            : `Legacy binary Office files are not supported. Save the file as .${format} or export to PDF.`,
        );
      }
      if (!hasZipLocalHeaderSignature(content)) {
        throw new DocumentUploadError(
          400,
          `The file has no valid ${format.toUpperCase()} (OOXML ZIP) signature.`,
        );
      }
      return { fileName, format, content };
    }
    end = bytes.indexOf(delimiter, suffixOffset);
  }
  throw malformed();
}

/** Backward-compatible alias for existing PDF upload callers. */
export const readPdfUpload = readDocumentUpload;
