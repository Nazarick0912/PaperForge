export class RevisionConflictError extends Error {
  constructor() {
    super("This document revision is no longer current.");
  }
}

export const currentTimestamp = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

// A clock rollback or a second write in the same millisecond must still invalidate readers.
export const nextRevision = `CASE WHEN updated_at >= ${currentTimestamp}
  THEN strftime('%Y-%m-%dT%H:%M:%fZ',updated_at,'+0.001 seconds')
  ELSE ${currentTimestamp} END`;
