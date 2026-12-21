import {
  ASSESSMENT_INTENT_HEADER,
  ASSESSMENT_INTENT_VALUE,
  AssessmentIdSchema,
  AssessmentListSchema,
  AssessmentPreviewRequestSchema,
  AssessmentPreviewSchema,
  AssessmentResponseSchema,
  AssessmentSeedSchema,
  MoodleExportRequestSchema,
  MoodlePreflightSchema,
  PdfExportRequestSchema,
  SaveAssessmentSchema,
  type Assessment,
  type PdfExportRequest,
} from "@paperforge/shared";
import { apiRequest, apiRequestWithReader } from "./client";
import { ApiClientError } from "./errors";
const base = "/api/v1/assessments";
const intentHeaders = { [ASSESSMENT_INTENT_HEADER]: ASSESSMENT_INTENT_VALUE };
const url = (id: string) => base + "/" + AssessmentIdSchema.parse(id);
export const listAssessments = () => apiRequest({ path: base, schema: AssessmentListSchema });
export async function getAssessment(id: string) {
  if (!AssessmentIdSchema.safeParse(id).success) throw new Error("Invalid assessment ID.");
  const a = await apiRequest({ path: url(id), schema: AssessmentResponseSchema });
  if (a.id.toLowerCase() !== id.toLowerCase())
    throw new Error("The server returned a different draft.");
  return a;
}
export const seedAssessments = () =>
  apiRequest({
    path: base + "/dev/seed",
    method: "POST",
    headers: intentHeaders,
    body: {},
    schema: AssessmentSeedSchema,
  });
export const saveAssessment = (a: Assessment) =>
  apiRequest({
    path: url(a.id),
    method: "PUT",
    headers: intentHeaders,
    body: SaveAssessmentSchema.parse(a),
    schema: AssessmentResponseSchema,
  });
export const deleteAssessment = (id: string) =>
  apiRequestWithReader(
    { path: url(id), method: "DELETE", headers: intentHeaders },
    async (response) => {
      if (response.status !== 204)
        throw new ApiClientError({ kind: "validation", message: "Deletion was not confirmed." });
    },
  );
export const previewAssessment = (
  assessment: Assessment,
  view: PdfExportRequest["view"],
  signal: AbortSignal,
) =>
  apiRequest({
    path: url(assessment.id) + "/preview",
    method: "POST",
    headers: intentHeaders,
    body: AssessmentPreviewRequestSchema.parse({ assessment, view }),
    schema: AssessmentPreviewSchema,
    signal,
    timeoutMs: 15000,
  });
export const moodlePreflight = (id: string) =>
  apiRequest({ path: url(id) + "/export/moodle-xml/preflight", schema: MoodlePreflightSchema });
export function exportAssessment(
  id: string,
  view: PdfExportRequest["view"] | "moodle",
  acceptWarnings = false,
) {
  const xml = view === "moodle";
  const mime = xml ? "application/xml" : "application/pdf";
  return apiRequestWithReader(
    {
      path: url(id) + "/export/" + (xml ? "moodle-xml" : "pdf"),
      method: "POST",
      headers: { ...intentHeaders, Accept: mime },
      timeoutMs: 60000,
      body: xml
        ? MoodleExportRequestSchema.parse({ acceptWarnings })
        : PdfExportRequestSchema.parse({ view }),
    },
    async (response) => {
      const filename = /^attachment; filename="([\w-]+\.(pdf|xml))"$/.exec(
        response.headers.get("content-disposition") ?? "",
      )?.[1];
      if (
        !filename?.endsWith(xml ? ".xml" : ".pdf") ||
        response.headers.get("content-type")?.split(";")[0] !== mime
      )
        throw new ApiClientError({ kind: "validation", message: "Invalid export response." });
      const href = URL.createObjectURL(await response.blob());
      const a = document.createElement("a");
      a.href = href;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(href), 30000);
    },
  );
}
