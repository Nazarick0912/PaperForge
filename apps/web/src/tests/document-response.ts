import { DOCUMENT_REVISION_HEADER, LEGACY_DOCUMENT_REVISION } from "@paperforge/shared";

export function documentResponse(value: unknown, revision = LEGACY_DOCUMENT_REVISION) {
  return Response.json(value, { headers: { [DOCUMENT_REVISION_HEADER]: revision } });
}
