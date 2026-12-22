import type { Slide, Source } from "../types";
import { slides } from "./slides";
import { generalTemplates } from "./general";

type Style = "Lecture" | "Concise" | "With examples";

const readingSections: Record<string, string> = {
  gs1: "Key terms",
  gs2: "Key terms",
  gs3: "Evidence",
  gs4: "Applications",
};

// The past paper revisits several examples from the lecture and textbook.
const sharedTopics: Record<string, string> = {
  rs2: "ts3",
  rs3: "ts4",
  rs4: "as5",
  rs5: "as7",
  rs6: "as3",
};
function material(source: Source) {
  const bank =
    source.subject === "general"
      ? generalTemplates(source.topics[0] || source.title, source.title).slides
      : slides[source.subject];
  return bank.flatMap((row) => {
    const section =
      source.subject === "general"
        ? source.sections.find((s) => s.heading === readingSections[row.id])
        : source.sections.find(
            (s) => s.page === row.citation?.page && s.excerpt.includes(row.citation.snippet),
          );
    return section
      ? [{ row, citation: { sourceId: source.id, page: section.page, snippet: section.excerpt } }]
      : [];
  });
}

// Interleave sources in selection order. A second upload can share the same lesson.
function selection(sources: Source[]) {
  const pools = sources.map(material);
  const seen = new Set<string>();
  const result: ReturnType<typeof material> = [];
  for (let i = 0; pools.some((pool) => i < pool.length); i++) {
    for (const pool of pools) {
      const item = pool[i];
      if (!item) continue;
      const { row } = item;
      if (row.layout === "title" && result.length) continue;
      const topic = sharedTopics[row.id] ?? row.id;
      if (seen.has(topic) || (row.layout === "diagram" && seen.has(row.figureId))) continue;
      seen.add(topic);
      if (row.layout === "diagram") seen.add(row.figureId);
      result.push(item);
    }
  }
  return result;
}

export function availableSlides(sources: Source[]) {
  return selection(sources).length;
}

export function draftOutline(sources: Source[], count: number, style: Style): Slide[] {
  let lastCallout = -2;
  let callouts = 0;
  return selection(sources)
    .slice(0, Math.max(0, count))
    .map(({ row, citation }, index) => {
      const {
        variants,
        short: _short,
        discussion: _question,
        expectedAnswer: _answer,
        ...original
      } = row;
      const slide =
        style === "Concise"
          ? variants.shortened
          : style === "With examples"
            ? variants.withExample
            : original;
      // Interleaving two lessons can put their callouts back to back.
      if (slide.layout === "callout") {
        if (callouts === 2 || lastCallout === index - 1) {
          const { statement, support, layout: _layout, ...base } = slide;
          const example = variants.withExample;
          const extra =
            row.layout === "callout" && example.layout === "callout"
              ? example.support.slice(row.support.length).trim()
              : "";
          const bullets =
            extra && row.layout === "callout"
              ? [statement, style === "With examples" ? row.support : support, extra]
              : [statement, support];
          return structuredClone<Slide>({
            ...base,
            layout: "bullets",
            bullets,
            id: crypto.randomUUID(),
            citation,
          });
        }
        lastCallout = index;
        callouts++;
      }
      return structuredClone({ ...slide, id: crypto.randomUUID(), citation });
    });
}
