import type { SourceDocument, SourceReference } from "@paperforge/shared";

// Mirror MAX_GENERATION_TEXT_SEGMENTS and MAX_GENERATION_TEXT_LENGTH in
// apps/api/src/services/ai/evidence.ts. Count verbatim UTF-16 units.
export const maxExcerpts = 32;
export const maxCharacters = 24_000;

export function nativeExcerpts(source: SourceDocument) {
  const evidence =
    source.ingestion &&
    new Map(source.ingestion.segmentEvidence.map((item) => [item.segmentId.toLowerCase(), item]));
  let heading = "";
  return source.segments.flatMap(({ id, text, locator }, index) => {
    const item = evidence?.get(id.toLowerCase());
    if (!text.trim() || (evidence && (item?.kind !== "text" || item.origin !== "native")))
      return [];
    const provenance = item?.provenance;
    const page =
      locator?.kind === "pdf-page"
        ? locator.pageNumber
        : provenance?.kind === "pdf"
          ? provenance.pageNumber
          : undefined;
    const slide =
      locator?.kind === "pptx-slide"
        ? locator.slideNumber
        : provenance?.kind === "pptx"
          ? provenance.slideNumber
          : undefined;
    const paragraph =
      locator?.kind === "docx-paragraph"
        ? locator.paragraphNumber
        : provenance?.kind === "docx"
          ? provenance.paragraphNumber
          : undefined;
    const location = page
      ? "Page " + page
      : slide
        ? "Slide " + slide
        : paragraph
          ? "Paragraph " + paragraph
          : "Excerpt " + (index + 1);
    // The source contract retains paragraph numbers but not Word style names.
    if (
      /^(?:#{1,6}\s|(?:chapter|section|unit|module|lesson|part)\s+\S|\d+(?:\.\d+)+\s)/iu.test(
        text.trimStart(),
      )
    )
      heading = text.trim().slice(0, 120);
    const group = page || slide ? location : heading || "Excerpts";
    return [{ id, text, location, group }];
  });
}
export type Excerpt = ReturnType<typeof nativeExcerpts>[number];
export type Material = { documentId: string; items: Excerpt[] };
export function chooseExcerpts(materials: Material[], saved: Record<string, string[]>) {
  let count = 0,
    characters = 0;
  const documents = materials.map(({ documentId, items }) => {
    const manual = saved[documentId];
    const ids = new Set(manual);
    const selected = new Set<string>();
    for (const item of items)
      if (ids.has(item.id)) {
        selected.add(item.id);
        count++;
        characters += item.text.length;
      }
    return { documentId, items, selected, manual: !!manual };
  });
  // Reserve one usable excerpt per source when possible. A source with a
  // single long paragraph may need more than an equal share of the budget.
  const automatic = documents
    .filter((doc) => !doc.manual)
    .map((doc) => {
      const minimum = doc.items.reduce((min, item) => Math.min(min, item.text.length), Infinity);
      return { ...doc, minimum: minimum <= maxCharacters ? minimum : 0, next: 0 };
    });
  let reserved = automatic.reduce((sum, doc) => sum + doc.minimum, 0);
  if (reserved > maxCharacters - characters) reserved = 0;
  // Fill in rounds so short documents release unused slots to the others.
  let added = true;
  while (added && count < maxExcerpts) {
    added = false;
    for (const doc of automatic) {
      if (count === maxExcerpts) break;
      if (doc.next === 0) reserved = Math.max(0, reserved - doc.minimum);
      while (doc.next < doc.items.length) {
        const item = doc.items[doc.next++]!;
        if (characters + item.text.length + reserved > maxCharacters) continue;
        doc.selected.add(item.id);
        characters += item.text.length;
        count++;
        added = true;
        break;
      }
    }
  }
  const references = documents.flatMap<SourceReference>(({ documentId, items, selected }) =>
    selected.size && selected.size === items.length
      ? [{ documentId }]
      : items
          .filter((item) => selected.has(item.id))
          .map((item) => ({ documentId, segmentId: item.id })),
  );
  const problem =
    count > maxExcerpts || characters > maxCharacters
      ? "Reduce the selected excerpts."
      : documents.some((doc) => !doc.selected.size)
        ? "Choose an excerpt from each source or remove unused sources."
        : "";
  return { documents, references, problem, count, characters };
}
