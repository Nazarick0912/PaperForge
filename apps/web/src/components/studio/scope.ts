import type { SourceDocument, SourceReference, SourceRetrieval } from "@paperforge/shared";

export function sourcePosition(source: SourceDocument, index: number) {
  const locator = source.segments[index]?.locator;
  const provenance = source.ingestion?.segmentEvidence[index]?.provenance;
  if (locator?.kind === "pdf-page") return locator.pageNumber;
  if (locator?.kind === "pptx-slide") return locator.slideNumber;
  if (locator?.kind === "docx-paragraph") return locator.paragraphNumber;
  if (provenance?.kind === "pdf") return provenance.pageNumber;
  if (provenance?.kind === "pptx") return provenance.slideNumber;
  if (provenance?.kind === "docx") return provenance.paragraphNumber;
}
export function locationUnit(format: SourceDocument["format"]) {
  return format === "pdf" ? "Page" : format === "pptx" ? "Slide" : "Paragraph";
}

export function locationLabel(unit: string, positions: number[]) {
  const numbers = [...new Set(positions)].sort((a, b) => a - b);
  const ranges: string[] = [];
  for (let i = 0; i < numbers.length; i++) {
    const start = numbers[i]!;
    while (numbers[i + 1] === numbers[i]! + 1) i++;
    ranges.push(start === numbers[i] ? String(start) : start + " to " + numbers[i]);
  }
  return numbers.length ? unit + (numbers.length > 1 ? "s " : " ") + ranges.join(", ") : "";
}

export function documentScope({ source, overview, readiness, contentSummary }: SourceRetrieval) {
  const unit = locationUnit(source.format);
  const lines = new Map(
    source.segments.map(({ id, text }, index) => {
      const evidence = source.ingestion?.segmentEvidence[index];
      const body =
        evidence?.kind === "text" && evidence.origin === "ai"
          ? (evidence.recoveredText ?? text)
          : text;
      return [id.toLowerCase(), { id, position: sourcePosition(source, index), body }];
    }),
  );
  const sections = overview?.sections.length
    ? overview.sections
    : [{ title: "Source text", keyConcepts: [], segmentIds: source.segments.map((s) => s.id) }];
  const grouped = sections
    .map((section) => {
      const parts = new Map<number | undefined, string[]>();

      const ids: string[] = [];
      for (const id of section.segmentIds) {
        const line = lines.get(id.toLowerCase());
        if (!line) continue;
        ids.push(line.id);

        const group = parts.get(line.position) ?? [];
        group.push(line.id);
        parts.set(line.position, group);
      }
      const places = [...parts].map(([position, ids]) => {
        const label = position === undefined ? "Other text" : unit + " " + position;
        const search = [label, ...ids.map((id) => lines.get(id.toLowerCase())!.body)]
          .join("\n")
          .toLowerCase();
        return { position, ids, label, search };
      });
      const range = locationLabel(
        unit,
        places.flatMap((p) => (p.position === undefined ? [] : [p.position])),
      );
      return {
        title: section.title,
        concepts: section.keyConcepts,
        range,
        ids,
        places,
        search: [section.title, ...section.keyConcepts, range, ...places.map((p) => p.search)]
          .join("\n")
          .toLowerCase(),
      };
    })
    .filter((section) => section.ids.length);
  const ids = new Set(grouped.flatMap((section) => section.ids));
  return { documentId: source.id, sections: grouped, unit, ids, readiness, contentSummary };
}
export type ScopeDocument = ReturnType<typeof documentScope>;

export function selectionLabel(doc: ScopeDocument, selected: Set<string>) {
  if (doc.ids.size === selected.size && selected.size) return "Whole document";
  const parts = doc.sections.length === 1 ? doc.sections[0]!.places : doc.sections;
  const count = parts.filter((p) => p.ids.some((id) => selected.has(id))).length;
  const unit = doc.sections.length === 1 ? doc.unit.toLowerCase() : "section";
  const partial = parts.some(
    (p) => p.ids.some((id) => selected.has(id)) && !p.ids.every((id) => selected.has(id)),
  );
  return (
    count +
    " of " +
    parts.length +
    " " +
    unit +
    (parts.length === 1 ? "" : "s") +
    (partial ? " (partial)" : "")
  );
}

export function chooseScope(materials: ScopeDocument[], saved: Record<string, string[]>) {
  const references: SourceReference[] = [];
  let problem = "";
  const documents = materials.map((doc) => {
    const { documentId, readiness } = doc;
    const manual = saved[documentId];
    const wanted = manual && new Set(manual.map((id) => id.toLowerCase()));
    const selected = wanted
      ? new Set([...doc.ids].filter((id) => wanted.has(id.toLowerCase())))
      : doc.ids;
    if (!selected.size || (wanted && wanted.size !== selected.size))
      problem = "Choose available parts from each source or remove unused sources.";
    if (manual) references.push(...manual.map((segmentId) => ({ documentId, segmentId })));
    else references.push({ documentId });
    const gaps: string[] = [];
    if (readiness?.state === "needs-check") {
      const positions = new Set(
        doc.sections.flatMap((s) =>
          s.places.filter((p) => p.ids.some((id) => selected.has(id))).map((p) => p.position),
        ),
      );
      for (const reason of readiness.reasons) {
        if (reason.severity !== "gap") continue;
        if (!reason.location) gaps.push(reason.message);
        else {
          const relevant = reason.location.numbers.filter((n) => !manual || positions.has(n));
          if (relevant.length) gaps.push(locationLabel(doc.unit, relevant));
        }
      }
    }
    return { ...doc, selected, gaps: [...new Set(gaps)] };
  });
  return { documents, references, problem };
}
