// v1 has no separate advisory reason code. Only OTHER_LIMITATION with this
// prefix is benign. A partial read retains its loss-specific code.
export const NO_READING_NEEDED_PREFIX = "No reading needed.";
export const PARTIALLY_READ_PREFIX = "Partially read.";
// Table content that no segment holds. Readiness counts one lost table per warning.
export const TABLE_CONTENT_OMITTED = "Unsupported table cell content was also omitted.";
export const TABLE_TOO_DEEP = "is nested too deeply and was skipped.";
export const TABLE_NO_READABLE_CELLS =
  "Table contained no readable text cells and could not be emitted as canonical SourceTable evidence.";
export const TABLE_VALIDATION_FAILED =
  "Table observation failed canonical SourceTable validation and was omitted rather than coerced.";
export const DOCX_CONTENT_OMITTED = "Some Word content could not be read.";
export const HANDWRITING_OVERLAP =
  "Some handwriting may still be included. Check the marked pages before generating material.";
export const HANDWRITING_REMOVED =
  "Text matching handwriting was left out. Some handwriting may still be included.";
export const SCAN_INCOMPLETE =
  "The page could not be read in full. Its text layer was left out because it may include handwriting.";
export const READING_ORDER = "Some text may be out of order. Check the reading order.";
// Sources saved earlier hold this wording.
export const OLD_READING_ORDER = "The questions may be mixed up. Check their reading order.";
export const DOCX_HEADING_SUFFIX = "/heading";
