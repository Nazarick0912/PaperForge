// v1 has no separate advisory reason code. Only OTHER_LIMITATION with this
// prefix is benign. A partial read retains its loss-specific code and is a gap.
export const NO_READING_NEEDED_PREFIX = "No reading needed.";
export const PARTIALLY_READ_PREFIX = "Partially read.";
// Table content that no segment holds. Readiness counts one lost table per warning.
export const TABLE_CONTENT_OMITTED = "Unsupported table cell content was also omitted.";
export const TABLE_TOO_DEEP = "is nested too deeply and was skipped.";
export const DOCX_CONTENT_OMITTED = "Some Word content could not be read.";
export const HANDWRITING_OVERLAP =
  "Some text could be printed or handwritten. Check it before generating material.";
export const DOCX_HEADING_SUFFIX = "/heading";
