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
import { lecturePlans, sourceLocation } from "./lecture-drafting";
import {
  draftPdfQuestions,
  hasLetteredQuestions,
  instructionsHeading,
  isAdministrativeLine,
  questionNumber,
  removePdfPageLabels,
  sectionHeading,
  segmentLines,
  type PdfExcerpt,
} from "./pdf-drafting";
import {
  bulletMarker,
  draftPdfComparison,
  joinPdfBulletLines,
  pdfNativeTextBounds,
} from "./pdf-teaching-points";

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

export function withoutSampleSourceReferences(deck: SlideDeck): SlideDeck {
  const persistedReferences = (references: SlideDeck["sourceReferences"]) =>
    references.filter(({ documentId }) => !sampleIds.has(documentId.toLowerCase()));
  return {
    ...deck,
    sourceReferences: persistedReferences(deck.sourceReferences),
    sections: deck.sections.map((section) => ({
      ...section,
      sourceReferences: persistedReferences(section.sourceReferences),
      slides: section.slides.map((slide) => ({
        ...slide,
        sourceReferences: persistedReferences(slide.sourceReferences),
      })),
    })),
  };
}

type SourceSegment = SourceDocument["segments"][number];
type SourceExcerpt = PdfExcerpt & {
  question?: { title: string; summary: string };
  lecturePlan?: { title: string; summary: string };
};

function readableTextSegments(source: SourceDocument): SourceSegment[] {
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

export function readablePdfSegments(source: SourceDocument): SourceSegment[] {
  return removePdfPageLabels(source, readableTextSegments(source));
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
const subpartMarker = /^(?:\((?:[a-z]|\d+|[ivxlcdm]{2,6})\)|[a-z][.)]|[ivxlcdm]{2,6}[.)])(?=\s|$)/i;
function excerptLines({ segments }: SourceExcerpt) {
  return segments.flatMap(({ text }) => segmentLines(text));
}

function hasQuestions(lines: readonly string[]) {
  return lines.some(
    (line) =>
      (questionNumber(line) !== undefined || subpartMarker.test(line)) &&
      !isAdministrativeLine(line),
  );
}

function discardInstructionPages(excerpts: SourceExcerpt[]) {
  const inspected = excerpts.map((excerpt) => {
    const lines = excerptLines(excerpt);
    return {
      excerpt,
      questionPage: hasQuestions(lines),
      instructionPage: lines.slice(0, 5).some((line) => instructionsHeading.test(line)),
    };
  });
  if (!inspected.some(({ questionPage }) => questionPage)) return excerpts;
  return inspected.flatMap(({ excerpt, questionPage, instructionPage }) =>
    instructionPage && !questionPage ? [] : [excerpt],
  );
}

function draftPoints(lines: readonly string[]) {
  const examPage = hasQuestions(lines);
  const points: { text: string; question: boolean }[] = [];
  let question: { text: string; question: boolean } | undefined;
  let number: string | undefined;

  for (const line of lines) {
    if (examPage && isAdministrativeLine(line)) continue;
    if (instructionsHeading.test(line) || sectionHeading.test(line)) {
      question = undefined;
      number = undefined;
      if (examPage) continue;
    }

    const nextNumber = questionNumber(line);
    if (nextNumber !== undefined || subpartMarker.test(line)) {
      if (!question || (nextNumber !== undefined && number !== nextNumber)) {
        question = { text: line, question: true };
        number = nextNumber;
        points.push(question);
      } else {
        question.text += ` ${line}`;
      }
      continue;
    }
    if (question) {
      question.text += ` ${line}`;
      continue;
    }

    const candidates = bulletMarker.test(line)
      ? [line.replace(bulletMarker, "")]
      : Array.from(sentenceBoundaries.segment(line), ({ segment }) => segment.trim());
    points.push(...candidates.filter(Boolean).map((text) => ({ text, question: false })));
  }
  return [...new Map(points.map((point) => [point.text, point])).values()];
}

function shortenPoint(text: string) {
  const characters = Array.from(text);
  if (characters.length <= 220) return text;
  const prefix = characters.slice(0, 220).join("");
  const lastSpace = prefix.lastIndexOf(" ");
  return (lastSpace >= 165 ? prefix.slice(0, lastSpace) : prefix) + "…";
}

function draftExcerpt(
  excerpt: SourceExcerpt,
  index: number,
  sample: boolean,
  score: (text: string) => number,
  bounds?: ReturnType<typeof pdfNativeTextBounds>,
): { title: string; summary?: string; sourceSegments?: SourceSegment[] } {
  if (excerpt.lecturePlan) return excerpt.lecturePlan;
  if (excerpt.question) return excerpt.question;
  const pdfPageBounds = excerpt.pageNumber === undefined ? undefined : bounds;
  if (pdfPageBounds?.size) {
    const comparison = draftPdfComparison(excerpt.segments, pdfPageBounds, score, pointLimit);
    if (comparison) return comparison;
  }
  const lines = pdfPageBounds?.size
    ? joinPdfBulletLines(excerpt.segments, pdfPageBounds)
    : excerptLines(excerpt);
  const first = lines[0];
  if (sample && first) return { title: first, summary: lines.slice(1).join("\n") || undefined };

  const location =
    excerpt.pageNumber === undefined ? `Excerpt ${index + 1}` : `Page ${excerpt.pageNumber}`;
  const heading =
    first &&
    lines.length > 1 &&
    first.length <= 75 &&
    !bulletMarker.test(first) &&
    questionNumber(first) === undefined &&
    !subpartMarker.test(first) &&
    !isAdministrativeLine(first) &&
    !/[.!?。！？]$/.test(first)
      ? first
      : undefined;
  const ranked = draftPoints(heading ? lines.slice(1) : lines)
    .map((point, index) => ({ ...point, index, score: score(point.text) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, pointLimit)
    .sort((a, b) => a.index - b.index);
  return {
    title: heading ?? location,
    summary:
      ranked.map(({ text, question }) => (question ? text : shortenPoint(text))).join("\n") ||
      undefined,
  };
}

export function draftOutline(
  config: SlideGenerationConfig,
  documents: readonly SourceDocument[],
  lecture = false,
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
      document.format === "pdf"
        ? readablePdfSegments(document)
        : lecture
          ? readableTextSegments(document)
          : document.segments;
    const wholeSource = references.some(({ segmentId }) => !segmentId);
    const selectedIds = new Set(references.map(({ segmentId }) => segmentId?.toLowerCase()));
    const isSelected = (id: string) => wholeSource || selectedIds.has(id.toLowerCase());
    if (lecture) {
      return {
        document,
        references,
        excerpts: lecturePlans(document, textSegments, isSelected, score),
      };
    }
    const segments = textSegments.filter(({ id }) => isSelected(id));
    let excerpts = groupSourceExcerpts(document, segments);
    if (document.format === "pdf" && !sampleIds.has(document.id)) {
      const allExcerpts = groupSourceExcerpts(document, textSegments);
      const examQuestions = hasLetteredQuestions(allExcerpts) ? draftPdfQuestions(excerpts) : [];
      excerpts = examQuestions.length > 0 ? examQuestions : discardInstructionPages(excerpts);
    }
    return [{ document, references, excerpts }];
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
  const defaultCount = allSamples ? maximumCount : Math.min(lecture ? 24 : 8, maximumCount);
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
        const bounds =
          !lecture && source.document.format === "pdf"
            ? pdfNativeTextBounds(source.document)
            : undefined;
        const ranked = source.excerpts
          .map((excerpt, index) => ({
            excerpt,
            index,
            score: score(excerpt.segments.map(({ text }) => text).join(" ")),
          }))
          .sort((a, b) => b.score - a.score);
        const count = Math.min(1 + extraSlots, ranked.length);
        const excerpts =
          lecture && ranked[0]?.score === 0 && count > 1
            ? Array.from(
                { length: count },
                (_, index) => ranked[Math.round((index * (ranked.length - 1)) / (count - 1))],
              ).filter((entry) => entry !== undefined)
            : ranked.slice(0, count).sort((a, b) => a.index - b.index);
        extraSlots -= excerpts.length - 1;

        return {
          id: crypto.randomUUID(),
          title:
            source.document.fileName.replace(/\.[^.]+$/, "").trim() || source.document.fileName,
          sourceReferences: source.references,
          slides: excerpts.map(({ excerpt, index }) => {
            const { sourceSegments = excerpt.segments, ...plan } = draftExcerpt(
              excerpt,
              index,
              sampleIds.has(source.document.id),
              score,
              bounds,
            );
            return {
              id: crypto.randomUUID(),
              ...plan,
              layout: "titleAndContent",
              sourceReferences: sourceSegments.map(({ id }) => ({ ...reference, segmentId: id })),
            };
          }),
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

// The deterministic service fills layouts from source excerpts, which can be
// longer than the outline summaries. Overlay only deliberate educator edits.
export function applyMockSummaries(
  deck: SlideDeck,
  original: SlideOutline,
  reviewed: SlideOutline,
) {
  const initial = new Map(
    original.sections.flatMap((section) =>
      section.slides.map((slide) => [slide.id, slide.summary] as const),
    ),
  );
  const changes = new Map<string, string>();
  for (const { slides } of reviewed.sections) {
    for (const { id, summary } of slides) {
      if (summary && summary !== initial.get(id)) changes.set(id, summary);
    }
  }
  if (!changes.size) return deck;
  const sections = deck.sections.map((section) => ({
    ...section,
    slides: section.slides.map((slide): Slide => {
      if (!slide.outlineSlideId) return slide;
      const text = changes.get(slide.outlineSlideId);
      if (!text) return slide;
      changes.delete(slide.outlineSlideId);
      switch (slide.layout) {
        case "title":
        case "sectionDivider":
          return { ...slide, subtitle: text };
        case "titleAndContent":
          return { ...slide, body: paragraph(text) };
        case "twoColumn":
          return { ...slide, leftColumn: { heading: "Key idea", content: paragraph(text) } };
      }
    }),
  }));
  if (changes.size) throw new Error("The generated deck is missing a reviewed slide.");
  return SlideDeckSchema.parse({ ...deck, sections });
}

export function expandOutline(
  outline: SlideOutline,
  theme: SlideThemeId,
  documents: readonly SourceDocument[],
  lecture = false,
): SlideDeck {
  const sources = new Map(
    documents
      .filter(({ id, format }) => (lecture || format === "pdf") && !sampleIds.has(id))
      .map((source) => [source.id.toLowerCase(), source]),
  );
  const recoveredIds = new Set(
    [...sources.values()].flatMap(({ ingestion }) =>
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
            const source = sources.get(documentId.toLowerCase());
            if (!source) return [];
            const segment = source.segments.find(
              ({ id }) => id.toLowerCase() === segmentId?.toLowerCase(),
            );
            const location = sourceLocation(segment);
            return [
              `Source: ${source.fileName}${location ? `, ${location}` : ""}`,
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
