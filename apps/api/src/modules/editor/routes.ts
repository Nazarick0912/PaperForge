import {
  ASSESSMENT_INTENT_HEADER,
  ASSESSMENT_INTENT_VALUE,
  AssessmentIdSchema,
  AssessmentListSchema,
  AssessmentPreviewRequestSchema,
  AssessmentResponseSchema,
  AssessmentSeedSchema,
  DOCUMENT_REVISION_HEADER,
  DocumentMetadataResponseSchema,
  DocumentMetadataUpdateSchema,
  MoodleExportRequestSchema,
  MoodlePreflightSchema,
  PdfExportRequestSchema,
  SaveAssessmentSchema,
  assessmentMarks,
  exportFilename,
  type Assessment,
  type AssessmentSummary,
  type QuizAssessment,
} from "@paperforge/shared";
import { Hono, type Context } from "hono";
import type { z } from "zod";
import type { AppEnv } from "../../config/env.js";
import {
  AssessmentProtectedDeleteError,
  AssessmentProvenanceImmutableError,
  type createRepositories,
} from "../../infrastructure/database/repositories.js";
import { createErrorResponse } from "../../middleware/errors.js";
import { isJsonContentType, readBoundedJsonBody, readJsonRequest } from "../../middleware/json.js";
import { createLocalOnlyMiddleware } from "../../middleware/local-only.js";
import { expectedRevision, parseMetadataQuery } from "../../routes/metadata-query.js";
import { sampleExam, sampleQuiz } from "./samples.js";
import { moodleWarnings, moodleXml } from "./moodle.js";
import { printHtml, renderPdf } from "./pdf.js";
import { inspectAssessmentMath } from "./math.js";

export interface AssessmentDependencies {
  repository: ReturnType<typeof createRepositories>["assessments"];
  privateDir: string;
  pdf?: typeof renderPdf;
}
function summary({
  assessment: a,
  courseCode,
  status,
  createdAt,
  updatedAt,
}: ReturnType<
  AssessmentDependencies["repository"]["listWithMetadata"]
>[number]): AssessmentSummary {
  return {
    id: a.id,
    title: a.title,
    kind: a.kind,
    totalMarks: assessmentMarks(a) / 100,
    questionCount:
      a.kind === "quiz" ? a.questions.length : a.sections.reduce((n, s) => n + s.items.length, 0),
    course: courseCode,
    courseCode,
    status,
    subject: null,
    updatedAt,
    createdAt,
  };
}
function attachment(c: Context, filename: string) {
  c.header("Content-Disposition", 'attachment; filename="' + filename + '"');
  c.header("X-Content-Type-Options", "nosniff");
}
const invalid = (c: Context, message = "Invalid assessment request.") =>
  createErrorResponse(c, 400, "VALIDATION_ERROR", message);
const missing = (c: Context) => createErrorResponse(c, 404, "NOT_FOUND", "Assessment not found.");
const matches = (a: Assessment, id: string) => a.id.toLowerCase() === id.toLowerCase();

function moodleExportWarnings(a: QuizAssessment) {
  return [
    ...inspectAssessmentMath(a).warnings.map((warning) => ({ ...warning, blocking: true })),
    ...moodleWarnings(a),
  ];
}

export function createAssessmentRoutes(
  config: AppEnv,
  { repository, privateDir, pdf = renderPdf }: AssessmentDependencies,
) {
  const routes = new Hono();
  routes.use(
    "*",
    createLocalOnlyMiddleware(config, {
      intentHeader: ASSESSMENT_INTENT_HEADER,
      intentValue: ASSESSMENT_INTENT_VALUE,
      deniedMessage: "The request lacks permitted local assessment editor intent.",
      protectedMethods: ["POST", "PUT", "DELETE"],
    }),
  );
  routes.use("*", async (c, next) => {
    const method = c.req.method;
    const origin = c.req.header("origin");
    if (
      c.req.header("sec-fetch-site") === "cross-site" ||
      ((method === "GET" || method === "HEAD") &&
        origin !== undefined &&
        origin !== "http://" + c.req.header("host"))
    ) {
      return createErrorResponse(c, 403, "HTTP_ERROR", "Use the local PaperForge address.");
    }
    if ((method === "POST" || method === "PUT") && !isJsonContentType(c.req.header("content-type")))
      return invalid(c, "Send a JSON request.");
    await next();
  });
  routes.get("/", (c) =>
    c.json(AssessmentListSchema.parse(repository.listWithMetadata().map(summary))),
  );
  if (config.NODE_ENV !== "production")
    routes.post("/dev/seed", (c) => {
      const exam = sampleExam(),
        quiz = sampleQuiz();
      repository.create(exam);
      repository.create(quiz);
      return c.json(AssessmentSeedSchema.parse({ examId: exam.id, quizId: quiz.id }), 201);
    });
  routes.use("/:id/*", async (c, next) => {
    if (c.req.param("id") === "dev") return c.notFound();
    if (!AssessmentIdSchema.safeParse(c.req.param("id")).success)
      return invalid(c, "Invalid assessment ID.");
    await next();
  });
  routes.get("/:id", (c) => {
    const saved = repository.getWithRevision(c.req.param("id"));
    if (!saved) return missing(c);
    c.header(DOCUMENT_REVISION_HEADER, saved.revision);
    return c.json(AssessmentResponseSchema.parse(saved.value));
  });
  routes.put("/:id", async (c) => {
    const metadata = parseMetadataQuery(c.req.url);
    if (!metadata.success) return invalid(c, "Invalid document metadata query.");
    const body = await readBoundedJsonBody(c.req.raw, 16 * 1024 * 1024, c.req.raw.signal);
    if (!body.ok && body.kind === "too-large")
      return createErrorResponse(c, 413, "HTTP_ERROR", "Payload too large.");
    const result = SaveAssessmentSchema.safeParse(body.ok ? body.data : null);
    const id = c.req.param("id");
    if (!result.success || !matches(result.data, id))
      return invalid(c, "The assessment or its ID is invalid.");
    const expected = expectedRevision(c);
    if (expected.response) return expected.response;
    const previous = repository.get(id);
    if (previous && previous.kind !== result.data.kind)
      return createErrorResponse(c, 409, "HTTP_ERROR", "Assessment kind cannot change.");
    try {
      const saved = repository.save(result.data, metadata.data, expected.value);
      c.header(DOCUMENT_REVISION_HEADER, saved.revision);
      return c.json(AssessmentResponseSchema.parse(saved.value));
    } catch (error) {
      if (error instanceof AssessmentProvenanceImmutableError) {
        return createErrorResponse(c, 409, "HTTP_ERROR", error.message);
      }
      throw error;
    }
  });
  routes.patch("/:id", async (c) => {
    const body = await readJsonRequest(
      c,
      DocumentMetadataUpdateSchema,
      "Invalid assessment metadata.",
    );
    if (body.response) return body.response;
    const metadata = repository.updateMetadata(c.req.param("id"), body.data);
    return metadata ? c.json(DocumentMetadataResponseSchema.parse(metadata)) : missing(c);
  });
  routes.delete("/:id", (c) => {
    const expected = expectedRevision(c);
    if (expected.response) return expected.response;
    try {
      return repository.delete(c.req.param("id"), expected.value) ? c.body(null, 204) : missing(c);
    } catch (error) {
      if (error instanceof AssessmentProtectedDeleteError) {
        return createErrorResponse(c, 409, "HTTP_ERROR", error.message);
      }
      throw error;
    }
  });
  async function readCommand<T>(c: Context, schema: z.ZodType<T>, maxBytes?: number) {
    const result = await readJsonRequest(c, schema, "Invalid assessment request.", maxBytes);
    if (result.response?.status === 400) return { response: invalid(c) };
    return result;
  }
  routes.post("/:id/preview", async (c) => {
    const result = await readCommand(c, AssessmentPreviewRequestSchema, 16 * 1024 * 1024);
    if (result.response) return result.response;
    if (!matches(result.data.assessment, c.req.param("id"))) return invalid(c);
    const { assessment, view, courseCode } = result.data;
    return c.json({ html: printHtml(assessment, view, undefined, undefined, courseCode) });
  });
  routes.post("/:id/export/pdf", async (c) => {
    const result = await readCommand(c, PdfExportRequestSchema);
    if (result.response) return result.response;
    const a = repository.get(c.req.param("id"));
    if (!a) return missing(c);
    const math = inspectAssessmentMath(a);
    const [warning] = math.warnings;
    if (warning) return invalid(c, warning.message);
    try {
      const { view } = result.data;
      const p = a.presentationProfile;
      const needsCount =
        p &&
        (p.runningChrome.showContinuationMarker ||
          (view === "questionPaper" && p.includeCoverPage && p.runningChrome.showCoverPageCount));
      const courseCode = repository.courseCode(a.id);
      const layout = (count?: number) => printHtml(a, view, math, count, courseCode);
      const data = await pdf(layout(), privateDir, needsCount ? layout : undefined);
      attachment(c, exportFilename(a.title, result.data.view));
      c.header("Content-Type", "application/pdf");
      return c.body(new Uint8Array(data));
    } catch {
      return createErrorResponse(
        c,
        503,
        "HTTP_ERROR",
        "PDF rendering failed. Install Chromium, Chrome or Edge, or set PDF_BROWSER_PATH to the browser executable.",
      );
    }
  });
  routes.get("/:id/export/moodle-xml/preflight", (c) => {
    const a = repository.get(c.req.param("id"));
    if (!a) return missing(c);
    if (a.kind !== "quiz") return invalid(c, "Moodle XML requires a quiz.");
    return c.json(MoodlePreflightSchema.parse({ warnings: moodleExportWarnings(a) }));
  });
  routes.post("/:id/export/moodle-xml", async (c) => {
    const result = await readCommand(c, MoodleExportRequestSchema);
    if (result.response) return result.response;
    const a = repository.get(c.req.param("id"));
    if (!a) return missing(c);
    if (a.kind !== "quiz") return invalid(c, "Moodle XML requires a quiz.");
    const warnings = moodleExportWarnings(a);
    const blocker = warnings.find((w) => w.blocking);
    if (blocker) return invalid(c, blocker.message);
    if (warnings.length && !result.data.acceptWarnings)
      return invalid(c, "Review Moodle export warnings first.");
    const xml = moodleXml(a);
    attachment(c, exportFilename(a.title, "moodle"));
    c.header("Content-Type", "application/xml; charset=utf-8");
    return c.body(xml);
  });
  return routes;
}
