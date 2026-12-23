import type { PdfExportRequest } from "./schemas/assessment-http.js";

export function exportFilename(
  title: string,
  format: PdfExportRequest["view"] | "moodle" | "pptx",
): string {
  if (format !== "pptx") {
    const name = title.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 80);
    const suffix = format === "moodle" ? "moodle.xml" : format + ".pdf";
    return "paperforge-" + name + "-" + suffix;
  }
  const slug = title
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .slice(0, 80)
    .replace(/^-|-$/g, "");
  return `PaperForge${slug ? `-${slug}` : "-Slides"}.pptx`;
}
