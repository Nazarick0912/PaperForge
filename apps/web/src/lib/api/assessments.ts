import {
  ASSESSMENT_INTENT_HEADER,
  ASSESSMENT_INTENT_VALUE,
  DocumentMetadataResponseSchema,
  AssessmentIdSchema,
  AssessmentListSchema,
  AssessmentPreviewRequestSchema,
  AssessmentPreviewSchema,
  AssessmentResponseSchema,
  MoodleExportRequestSchema,
  MoodlePreflightSchema,
  PdfExportRequestSchema,
  SaveAssessmentSchema,
  type Assessment,
  type PdfExportRequest,
} from "@paperforge/shared";
import {
  apiDownload,
  metadataQuery,
  apiRequest,
  apiRequestWithReader,
  documentRequest,
  revisionHeaders,
} from "./client";
import { ApiClientError } from "./errors";
const base = "/api/v1/assessments";
const intentHeaders = { [ASSESSMENT_INTENT_HEADER]: ASSESSMENT_INTENT_VALUE };
const url = (id: string) => base + "/" + AssessmentIdSchema.parse(id);
export const listAssessments = (signal?: AbortSignal) =>
  apiRequest({ signal, path: base, schema: AssessmentListSchema });
export async function getAssessment(id: string, signal?: AbortSignal) {
  if (!AssessmentIdSchema.safeParse(id).success) throw new Error("Invalid assessment ID.");
  const a = await documentRequest({ signal, path: url(id), schema: AssessmentResponseSchema });
  if (a.value.id.toLowerCase() !== id.toLowerCase())
    throw new Error("The server returned a different draft.");
  return a;
}
export const saveAssessment = (
  a: Assessment,
  meta?: Parameters<typeof metadataQuery>[0],
  signal?: AbortSignal,
  expected?: string,
) =>
  documentRequest({
    signal,
    path: url(a.id) + metadataQuery(meta),
    method: "PUT",
    headers: { ...intentHeaders, ...revisionHeaders(expected) },
    body: SaveAssessmentSchema.parse(a),
    schema: AssessmentResponseSchema,
  });
export const deleteAssessment = (id: string, expected?: string) =>
  apiRequestWithReader(
    {
      path: url(id),
      method: "DELETE",
      headers: { ...intentHeaders, ...revisionHeaders(expected) },
    },
    async (response) => {
      if (response.status !== 204)
        throw new ApiClientError({ kind: "validation", message: "Deletion was not confirmed." });
    },
  );
export const previewAssessment = (
  assessment: Assessment,
  view: PdfExportRequest["view"],
  signal: AbortSignal,
  courseCode: string,
) =>
  apiRequest({
    path: url(assessment.id) + "/preview",
    method: "POST",
    headers: intentHeaders,
    body: AssessmentPreviewRequestSchema.parse({
      assessment,
      view,
      courseCode: courseCode.trim() || undefined,
    }),
    schema: AssessmentPreviewSchema,
    signal,
    timeoutMs: 15000,
  });
export const moodlePreflight = (id: string, signal: AbortSignal) =>
  apiRequest({
    signal,
    path: url(id) + "/export/moodle-xml/preflight",
    schema: MoodlePreflightSchema,
  });
export async function exportAssessment(
  id: string,
  view: PdfExportRequest["view"] | "moodle",
  signal: AbortSignal,
  acceptWarnings = false,
) {
  const xml = view === "moodle";
  const mime = xml ? "application/xml" : "application/pdf";
  const { headers, body } = await apiDownload(
    {
      path: url(id) + "/export/" + (xml ? "moodle-xml" : "pdf"),
      method: "POST",
      headers: { ...intentHeaders, Accept: mime },
      signal,
      timeoutMs: 60000,
      body: xml
        ? MoodleExportRequestSchema.parse({ acceptWarnings })
        : PdfExportRequestSchema.parse({ view }),
    },
    mime,
  );
  const filename = /^attachment; filename="([\w-]+\.(pdf|xml))"$/.exec(
    headers.get("content-disposition") ?? "",
  )?.[1];
  if (!filename?.endsWith(xml ? ".xml" : ".pdf"))
    throw new ApiClientError({ kind: "validation", message: "Invalid export response." });
  signal.throwIfAborted();
  const href = URL.createObjectURL(body);
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}
export function setAssessmentCourse(id: string, courseCode: string, signal: AbortSignal) {
  return apiRequest({
    path: url(id),
    method: "PATCH",
    headers: intentHeaders,
    body: { courseCode },
    schema: DocumentMetadataResponseSchema.refine((m) => m.id.toLowerCase() === id.toLowerCase()),
    signal,
  });
}
