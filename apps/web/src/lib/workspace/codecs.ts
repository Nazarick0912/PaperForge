import {
  AssessmentSchema,
  SlideDeckSchema,
  type ExamAssessment,
  type QuizAssessment,
  type SlideDeck,
  type PortableContent,
  type SlideContent,
  type QuizFillInBlankPrompt,
} from "@paperforge/shared";
import { outstanding } from "./issues";
import {
  contentToRichText,
  richTextToContent,
  richTextToSlideBody,
  richTextToSlideContent,
  blankToRichText,
  richTextToBlank,
} from "./rich-text";
import type { Doc, DocMeta, ExamDoc, QuizDoc, SlidesDoc, Issue } from "./types";

export {
  contentToRichText,
  richTextToContent,
  slideContentToRichText,
  richTextToSlideBody,
  richTextToSlideContent,
} from "./rich-text";
export type Canonical = ExamAssessment | QuizAssessment | SlideDeck;
type Result<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Only these string properties represent structured content. In particular,
// never interpret titles, accepted answers, objectives or notes on a slide.
const richFields = new Set([
  "instructions",
  "prompt",
  "modelAnswer",
  "guidance",
  "notes",
  "description",
  "explanation",
  "context",
  "content",
  "body",
]);

function edit(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(edit);
  if (!record(value)) return value;
  if ("blocks" in value) return contentToRichText(value as PortableContent);
  const draft: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "blankSentence") draft.prompt = blankToRichText(child as QuizFillInBlankPrompt);
    else draft[key] = edit(child);
  }
  return draft;
}

// Resolve the original by identity even after a move between parents, and
// then descend through unkeyed objects (marking, answer, columns) by field.
function originals(base?: Canonical) {
  const byId = new Map<string, Record<string, unknown>>();
  function visit(value: unknown) {
    if (Array.isArray(value)) value.forEach(visit);
    else if (record(value) && !("blocks" in value)) {
      if (typeof value.id === "string") byId.set(value.id, value);
      Object.values(value).forEach(visit);
    }
  }
  visit(base);
  return byId;
}

function candidate(doc: Doc, base?: Canonical) {
  const byId = originals(base);
  function convert(value: unknown, original?: unknown): unknown {
    if (Array.isArray(value)) return value.map((child) => convert(child));
    if (!record(value)) return value;
    const source =
      typeof value.id === "string" ? byId.get(value.id) : record(original) ? original : undefined;
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      if (
        value === doc &&
        (["courseCode", "status", "createdAt", "updatedAt"].includes(key) ||
          (key === "kind" && doc.kind === "slides"))
      )
        continue;
      if (key === "prompt" && value.kind === "fillInBlank" && typeof child === "string") {
        result.blankSentence = richTextToBlank(
          child,
          source?.blankSentence as QuizFillInBlankPrompt | undefined,
        );
      } else if (typeof child === "string" && richFields.has(key)) {
        const previous = source?.[key];
        if (doc.kind !== "slides")
          result[key] = richTextToContent(child, previous as PortableContent | undefined);
        else if (key === "body")
          result[key] = richTextToSlideBody(
            child,
            !!value.visual,
            previous as SlideContent | undefined,
          );
        else result[key] = richTextToSlideContent(child, previous as SlideContent | undefined);
      } else result[key] = convert(child, source?.[key]);
    }
    return result;
  }
  return convert(doc);
}

export function toDoc(value: ExamAssessment, meta?: DocMeta): ExamDoc;
export function toDoc(value: QuizAssessment, meta?: DocMeta): QuizDoc;
export function toDoc(value: SlideDeck, meta?: DocMeta): SlidesDoc;
export function toDoc(value: Canonical, meta?: DocMeta): Doc;
export function toDoc(value: Canonical, meta?: DocMeta): Doc {
  const { courseCode = "", status = "draft", createdAt = null, updatedAt = null } = meta ?? {};
  return {
    ...(edit(value) as Doc),
    kind: "kind" in value ? value.kind : "slides",
    courseCode,
    status,
    createdAt,
    updatedAt,
  } as Doc;
}

export function toCanonical(doc: ExamDoc, base?: Canonical): Result<ExamAssessment>;
export function toCanonical(doc: QuizDoc, base?: Canonical): Result<QuizAssessment>;
export function toCanonical(doc: SlidesDoc, base?: Canonical): Result<SlideDeck>;
export function toCanonical(doc: Doc, base?: Canonical): Result<Canonical>;
export function toCanonical(doc: Doc, base?: Canonical): Result<Canonical> {
  const parsed = (doc.kind === "slides" ? SlideDeckSchema : AssessmentSchema).safeParse(
    candidate(doc, base),
  );
  if (parsed.success) return { ok: true, value: parsed.data };
  const issues = outstanding(doc).filter((issue) => !issue.starter);
  if (!issues.length)
    issues.push({
      field: "add",
      text: "Check the document for missing or repeated items before saving.",
    });
  return { ok: false, issues };
}
