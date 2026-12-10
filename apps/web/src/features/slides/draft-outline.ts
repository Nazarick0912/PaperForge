import {
  checkSlideOutlineConformity,
  SlideDeckSchema,
  SlideOutlineSchema,
  SourceDocumentSchema,
  sourceReferenceResolves,
  type Slide,
  type SlideContent,
  type SlideDeck,
  type SlideGenerationConfig,
  type SlideOutline,
  type SlideOutlineSlide,
  type SlideThemeId,
  type SourceDocument,
} from "@paperforge/shared";

export const syntheticSources = [
  SourceDocumentSchema.parse({
    id: "42cf0000-53ae-4e66-b840-000000000001",
    fileName: "Reading data.pdf",
    format: "pdf",
    status: "ready",
    segments: [
      {
        id: "42cf0000-53ae-4e66-b840-000000000002",
        text: "Start with a question\nDecide what you need to know before looking at the numbers.",
        locator: { kind: "pdf-page", pageNumber: 1 },
      },
      {
        id: "42cf0000-53ae-4e66-b840-000000000003",
        text: "Check the context\nFind out what was measured, who was included, and when the data was collected.",
        locator: { kind: "pdf-page", pageNumber: 2 },
      },
    ],
    warnings: [],
  }),
  SourceDocumentSchema.parse({
    id: "42cf0000-53ae-4e66-b840-000000000004",
    fileName: "Comparing rates.docx",
    format: "docx",
    status: "partial",
    segments: [
      {
        id: "42cf0000-53ae-4e66-b840-000000000005",
        text: "Compare counts and rates\n12 out of 20 learners submitted an activity. The count is 12 and the submission rate is 60%.",
        locator: { kind: "docx-paragraph", paragraphNumber: 1 },
      },
      {
        id: "42cf0000-53ae-4e66-b840-000000000006",
        text: "Choose a fair comparison\nUse the same time period and definition when comparing rates across groups.",
        locator: { kind: "docx-paragraph", paragraphNumber: 2 },
      },
    ],
    warnings: [
      {
        code: "OMITTED_VISUAL_CONTENT",
        message: "An embedded chart is unavailable in this sample. The readable text is included.",
      },
    ],
  }),
];

const sampleIds = new Set(syntheticSources.map(({ id }) => id));

type SourceSegment = SourceDocument["segments"][number];
type SourceExcerpt = { segments: SourceSegment[]; pageNumber?: number };

export function readablePdfSegments(source: SourceDocument): SourceSegment[] {
  if (!source.ingestion) return source.segments;
  const evidence = new Map(
    source.ingestion.segmentEvidence.map((entry) => [entry.segmentId.toLowerCase(), entry]),
  );
  return source.segments.flatMap((segment) => {
    const entry = evidence.get(segment.id.toLowerCase());
    if (entry?.kind !== "text") return [];
    return [{ ...segment, text: entry.recoveredText ?? segment.text }];
  });
}

function topicWords(text: string) {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]{2,}/gu) ?? []
  );
}

function groupSourceExcerpts(source: SourceDocument, segments: SourceSegment[]): SourceExcerpt[] {
  if (source.format !== "pdf" || sampleIds.has(source.id)) {
    return segments.map((segment) => ({ segments: [segment] }));
  }

  const excerpts: SourceExcerpt[] = [];
  const pages = new Map<number, SourceExcerpt>();
  for (const segment of segments) {
    const pageNumber =
      segment.locator?.kind === "pdf-page" ? segment.locator.pageNumber : undefined;
    const page = pageNumber === undefined ? undefined : pages.get(pageNumber);
    if (page) {
      page.segments.push(segment);
      continue;
    }
    const excerpt = { segments: [segment], pageNumber };
    excerpts.push(excerpt);
    if (pageNumber !== undefined) pages.set(pageNumber, excerpt);
  }
  return excerpts;
}

const pointLimit = 4;
const sentenceBoundaries = new Intl.Segmenter(undefined, { granularity: "sentence" });
const explicitPoint =
  /^(?:[•●▪◦]|[-–*](?=\s)|\d+[.)](?=\s)|\([\da-z]+\)(?=\s)|(?:question|soalan)\s+\d+\b)/i;

function shortenPoint(text: string) {
  const characters = Array.from(text);
  if (characters.length <= 220) return text;
  const prefix = characters.slice(0, 220).join("");
  const lastSpace = prefix.lastIndexOf(" ");
  return (lastSpace >= 165 ? prefix.slice(0, lastSpace) : prefix) + "…";
}

function draftExcerpt(
  { segments, pageNumber }: SourceExcerpt,
  index: number,
  sample: boolean,
  score: (text: string) => number,
) {
  const lines = segments
    .map(({ text }) => text)
    .join("\n")
    .split(/\r\n?|\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const first = lines[0];
  if (sample && first) return { title: first, summary: lines.slice(1).join("\n") || undefined };

  const location = pageNumber === undefined ? `Excerpt ${index + 1}` : `Page ${pageNumber}`;
  const heading =
    first &&
    lines.length > 1 &&
    first.length <= 75 &&
    !explicitPoint.test(first) &&
    !/[.!?。！？]$/.test(first)
      ? first
      : undefined;
  const points = new Set<string>();
  for (const line of heading ? lines.slice(1) : lines) {
    const candidates = explicitPoint.test(line)
      ? [line.replace(/^(?:[•●▪◦]|[-–*](?=\s))\s*/, "")]
      : Array.from(sentenceBoundaries.segment(line), ({ segment }) => segment);
    for (const candidate of candidates) {
      const text = candidate.trim().replace(/\s+/g, " ");
      if (text) points.add(text);
    }
  }
  const ranked = [...points]
    .map((text, index) => ({ text, index, score: score(text) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, pointLimit)
    .sort((a, b) => a.index - b.index);
  return {
    title: heading ?? location,
    summary: ranked.map(({ text }) => shortenPoint(text)).join("\n") || undefined,
  };
}

export function draftOutline(
  config: SlideGenerationConfig,
  documents: readonly SourceDocument[],
): SlideOutline {
  const focus = new Set(topicWords(config.topicFocus ?? ""));
  function score(text: string) {
    if (focus.size === 0) return 0;
    return new Set(topicWords(text).filter((word) => focus.has(word))).size;
  }
  const sources = documents.flatMap((document) => {
    const references = config.sourceReferences.filter((ref) =>
      sourceReferenceResolves(ref, document),
    );
    if (references.length === 0) return [];
    const textSegments =
      document.format === "pdf" ? readablePdfSegments(document) : document.segments;
    const segments = textSegments.filter(({ id }) =>
      references.some(
        ({ segmentId }) => !segmentId || segmentId.toLowerCase() === id.toLowerCase(),
      ),
    );
    return [{ document, references, excerpts: groupSourceExcerpts(document, segments) }];
  });
  const referenceCount = sources.reduce((count, source) => count + source.references.length, 0);
  if (
    referenceCount !== config.sourceReferences.length ||
    sources.some(({ excerpts }) => excerpts.length === 0)
  ) {
    throw new Error("A selected source has no readable text for the outline.");
  }
  // Keep the cover and at least one slide per selected source, even for a shorter target.
  const maximumCount = 1 + sources.reduce((count, source) => count + source.excerpts.length, 0);
  const allSamples = sources.every(({ document }) => sampleIds.has(document.id));
  const defaultCount = allSamples ? maximumCount : Math.min(8, maximumCount);
  let extraSlots = Math.max(0, (config.targetSlideCount ?? defaultCount) - 1 - sources.length);

  return SlideOutlineSchema.parse({
    id: crypto.randomUUID(),
    title: config.title,
    intendedAudience: config.intendedAudience,
    sourceReferences: config.sourceReferences,
    sections: [
      {
        id: crypto.randomUUID(),
        title: "Introduction",
        learningObjectives: config.learningObjectives,
        sourceReferences: [],
        slides: [
          {
            id: crypto.randomUUID(),
            title: config.title,
            summary: config.topicFocus,
            layout: "title",
            sourceReferences: [],
          },
        ],
      },
      ...sources.map((source) => {
        const reference = { documentId: source.document.id };
        const excerpts = source.excerpts
          .map((excerpt, index) => ({
            excerpt,
            index,
            score: score(excerpt.segments.map(({ text }) => text).join(" ")),
          }))
          .sort((a, b) => b.score - a.score)
          .slice(0, 1 + extraSlots)
          .sort((a, b) => a.index - b.index);
        extraSlots -= excerpts.length - 1;

        return {
          id: crypto.randomUUID(),
          title:
            source.document.fileName.replace(/\.[^.]+$/, "").trim() || source.document.fileName,
          sourceReferences: source.references,
          slides: excerpts.map(({ excerpt, index }) => ({
            id: crypto.randomUUID(),
            ...draftExcerpt(excerpt, index, sampleIds.has(source.document.id), score),
            layout: "titleAndContent",
            sourceReferences: excerpt.segments.map(({ id }) => ({ ...reference, segmentId: id })),
          })),
        };
      }),
    ],
  });
}

function paragraph(text: string): SlideContent {
  return { blocks: [{ type: "paragraph", inlines: [{ type: "text", text }] }] };
}

function buildSlide(planned: SlideOutlineSlide, fromPdf: boolean, speakerNotes?: string): Slide {
  const base = {
    id: crypto.randomUUID(),
    title: planned.title,
    outlineSlideId: planned.id,
    sourceReferences: planned.sourceReferences,
    speakerNotes,
  };
  const portions =
    planned.summary
      ?.split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean) ?? [];
  const content: SlideContent =
    fromPdf && portions.length > 1
      ? {
          blocks: [
            {
              type: "unorderedList",
              items: portions.map((text) => ({ inlines: [{ type: "text", text }] })),
            },
          ],
        }
      : paragraph(planned.summary ?? planned.title);

  switch (planned.layout) {
    case "title":
    case "sectionDivider":
      return { ...base, layout: planned.layout, subtitle: planned.summary };
    case "twoColumn":
      return {
        ...base,
        layout: "twoColumn",
        leftColumn: { heading: "Key idea", content },
        rightColumn: {
          heading: "Discuss",
          content: paragraph("Explain the key idea in your own words."),
        },
      };
    default:
      return {
        ...base,
        layout: "titleAndContent",
        body: content,
      };
  }
}

export function expandOutline(
  outline: SlideOutline,
  theme: SlideThemeId,
  documents: readonly SourceDocument[],
): SlideDeck {
  const pdfs = new Map(
    documents
      .filter(({ id, format }) => format === "pdf" && !sampleIds.has(id))
      .map((source) => [source.id.toLowerCase(), source]),
  );
  const recoveredIds = new Set(
    [...pdfs.values()].flatMap(({ ingestion }) =>
      (ingestion?.segmentEvidence ?? []).flatMap((entry) =>
        entry.kind === "text" && entry.origin === "ai" ? [entry.segmentId.toLowerCase()] : [],
      ),
    ),
  );

  const deck = SlideDeckSchema.parse({
    id: crypto.randomUUID(),
    title: outline.title,
    aspectRatio: "16:9",
    theme,
    outlineId: outline.id,
    sourceReferences: outline.sourceReferences,
    sections: outline.sections.map((section) => {
      return {
        id: crypto.randomUUID(),
        title: section.title,
        outlineSectionId: section.id,
        learningObjectives: section.learningObjectives,
        sourceReferences: section.sourceReferences,
        slides: section.slides.map((planned, index) => {
          const citations = planned.sourceReferences.flatMap(({ documentId, segmentId }) => {
            const pdf = pdfs.get(documentId.toLowerCase());
            if (!pdf) return [];
            const segment = pdf.segments.find(
              ({ id }) => id.toLowerCase() === segmentId?.toLowerCase(),
            );
            const locator = segment?.locator;
            return [
              `Source: ${pdf.fileName}${locator?.kind === "pdf-page" ? `, page ${locator.pageNumber}` : ""}`,
              ...(segmentId && recoveredIds.has(segmentId.toLowerCase())
                ? ["Source page includes visually recovered text. Review it against the original."]
                : []),
            ];
          });
          const notes = [
            ...(index === 0 ? (section.learningObjectives ?? []) : []),
            ...new Set(citations),
          ].join("\n");
          return buildSlide(planned, citations.length > 0, notes || undefined);
        }),
      };
    }),
  });

  const conformity = checkSlideOutlineConformity(deck, outline);
  if (!conformity.conforms) throw new Error("The deck did not match the reviewed outline.");
  return deck;
}

export function syncDeckOutline(deck: SlideDeck, outline: SlideOutline) {
  const sections = deck.sections.map((section) => {
    const plannedSection = outline.sections.find(({ id }) => id === section.outlineSectionId);
    if (!plannedSection) throw new Error("The deck section has no matching outline section.");

    const plannedSlides: SlideOutlineSlide[] = [];
    const previousSlides = new Map(plannedSection.slides.map((slide) => [slide.id, slide]));
    const slides = section.slides.map((slide) => {
      const previous = slide.outlineSlideId && previousSlides.get(slide.outlineSlideId);
      if (previous) {
        plannedSlides.push(
          previous.layout === slide.layout ? previous : { ...previous, layout: slide.layout },
        );
        return slide;
      }
      if (slide.outlineSlideId) throw new Error("The slide has no matching outline entry.");

      const plannedSlide: SlideOutlineSlide = {
        id: crypto.randomUUID(),
        title: slide.title,
        summary: slide.subtitle,
        layout: slide.layout,
        sourceReferences: slide.sourceReferences,
      };
      plannedSlides.push(plannedSlide);
      return { ...slide, outlineSlideId: plannedSlide.id };
    });
    return { deck: { ...section, slides }, outline: { ...plannedSection, slides: plannedSlides } };
  });
  const nextDeck = SlideDeckSchema.parse({
    ...deck,
    sections: sections.map((entry) => entry.deck),
  });
  const nextOutline = SlideOutlineSchema.parse({
    ...outline,
    sections: sections.map((entry) => entry.outline),
  });
  if (!checkSlideOutlineConformity(nextDeck, nextOutline).conforms) {
    throw new Error("The updated deck did not match the outline.");
  }
  return { deck: nextDeck, outline: nextOutline };
}
