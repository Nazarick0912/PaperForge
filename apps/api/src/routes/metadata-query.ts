import {
  DocumentMetadataUpdateSchema,
  DocumentRevisionSchema,
  EXPECTED_REVISION_HEADER,
} from "@paperforge/shared";
import type { Context } from "hono";
import { createErrorResponse } from "../middleware/errors.js";

export function expectedRevision(c: Context) {
  const result = DocumentRevisionSchema.optional().safeParse(
    c.req.header(EXPECTED_REVISION_HEADER),
  );
  if (!result.success)
    return {
      response: createErrorResponse(c, 400, "VALIDATION_ERROR", "Invalid document revision."),
    };
  return { value: result.data };
}

export function parseMetadataQuery(url: string) {
  const query = new URL(url).searchParams;
  const courseCodes = query.getAll("courseCode");
  const statuses = query.getAll("status");
  if (courseCodes.length > 1 || statuses.length > 1) return { success: false } as const;
  const [courseCode] = courseCodes;
  const [status] = statuses;
  if (courseCode === undefined && status === undefined) {
    return { success: true, data: undefined } as const;
  }
  return DocumentMetadataUpdateSchema.safeParse({
    courseCode: courseCode === "" ? null : courseCode,
    status,
  });
}
