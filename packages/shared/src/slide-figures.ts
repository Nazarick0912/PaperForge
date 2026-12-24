import type { SourceDocument } from "./schemas/source-document.js";
import type { SourceDetailedProvenance } from "./schemas/source-ingestion.js";
import type { SourceLocator } from "./schemas/source-primitives.js";

function location(p: SourceDetailedProvenance | SourceLocator) {
  if (p.kind === "pdf" || p.kind === "pdf-page") return "Page " + p.pageNumber;
  if (p.kind === "pptx" || p.kind === "pptx-slide") return "Slide " + p.slideNumber;
  if (p.kind === "docx-paragraph") return "Paragraph " + p.paragraphNumber;
  return p.paragraphNumber ? "Paragraph " + p.paragraphNumber : p.elementId;
}

// Only direct links from canonical observations can nominate an image. A page
// used to read a smaller region can contain unrelated or deliberately excluded text.
export function slideFigures(document: SourceDocument) {
  const ingestion = document.ingestion;
  if (!ingestion) return [];
  const assets = new Map(ingestion.visualAssets.map((asset) => [asset.id.toLowerCase(), asset]));
  const excluded = new Set<string>();
  const warnedLocations = new Set<string>();
  const excludedPages = new Set<string>();
  const counts = new Map<string, number>();
  const flagged =
    /\b(?:hand[ -]?writ(?:ten|ing)|decorative|repeated|omitted|redacted|excluded|left out)\b/i;
  for (const warning of document.warnings) {
    if (warning.code !== "OMITTED_VISUAL_CONTENT" && !flagged.test(warning.message)) continue;
    if (warning.locator) warnedLocations.add(location(warning.locator));
    else if (/\bhand[ -]?writ(?:ten|ing)\b/i.test(warning.message)) return [];
  }
  for (const item of [...ingestion.unresolvedVisuals, ...ingestion.auxiliaryContent]) {
    for (const id of item.visualAssetIds ?? []) excluded.add(id.toLowerCase());
    excludedPages.add(location(item.provenance));
  }
  for (const item of ingestion.segmentEvidence) {
    const key = location(item.provenance);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (
      item.extractionLosses?.length ||
      item.limitations?.some((note) => flagged.test(note)) ||
      item.uncertainty?.notes.some((note) => flagged.test(note))
    ) {
      excludedPages.add(key);
      for (const id of item.visualAssetIds ?? []) excluded.add(id.toLowerCase());
    }
  }
  const seen = new Set<string>();
  return ingestion.segmentEvidence.flatMap((item) => {
    if (item.kind !== "figure" && item.kind !== "chart") return [];
    const p = item.provenance;
    const place = location(p);
    if (warnedLocations.has(place)) return [];
    const reading =
      item.kind === "figure"
        ? (item.figure.caption ??
          [...item.figure.visibleLabels, ...item.figure.components.map((c) => c.label)].join(", "))
        : (item.chart.title ?? item.chart.categories?.join(", "));
    return (item.visualAssetIds ?? []).flatMap((id) => {
      const asset = assets.get(id.toLowerCase());
      if (
        !asset ||
        excluded.has(id.toLowerCase()) ||
        seen.has(asset.sha256) ||
        !["image/png", "image/jpeg"].includes(asset.mimeType) ||
        asset.byteLength > 10 * 1024 * 1024
      )
        return [];
      if (
        asset.kind === "rendered-page" &&
        (excludedPages.has(place) ||
          counts.get(place) !== 1 ||
          !(
            (p.kind === "pdf" && p.granularity === "page") ||
            (p.kind === "pptx" && p.granularity === "slide")
          ))
      )
        return [];
      seen.add(asset.sha256);
      return [
        {
          asset,
          location: place,
          reading: reading || place,
          citation: { documentId: document.id, segmentId: item.segmentId },
        },
      ];
    });
  });
}
