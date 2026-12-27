import { LEGACY_DOCUMENT_REVISION } from "@paperforge/shared";

export class RevisionConflictError extends Error {
  constructor() {
    super("This document revision is no longer current.");
  }
}

const timestampFormat = "%Y-%m-%dT%H:%M:%fZ";
export const currentTimestamp = `strftime('${timestampFormat}','now')`;

const parsedTimestamp = `strftime('${timestampFormat}',nullif(updated_at COLLATE NOCASE,'now'),'+0 seconds')`;
export const storedRevision = `CASE WHEN ${parsedTimestamp} >= '0000'
  THEN ${parsedTimestamp} ELSE '${LEGACY_DOCUMENT_REVISION}' END`;

// A clock rollback or a second write in the same millisecond must still invalidate readers.
export const nextRevision = `CASE WHEN ${storedRevision} >= ${currentTimestamp}
  THEN strftime('${timestampFormat}',${storedRevision},'+0.001 seconds')
  ELSE ${currentTimestamp} END`;
