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

export function draftSyntheticOutline(config: SlideGenerationConfig): SlideOutline {
  const sources = syntheticSources.flatMap((document) => {
    const references = config.sourceReferences.filter((ref) =>
      sourceReferenceResolves(ref, document),
    );
    if (references.length === 0) return [];
    const segments = document.segments.filter(({ id }) =>
      references.some(
        ({ segmentId }) => !segmentId || segmentId.toLowerCase() === id.toLowerCase(),
      ),
    );
    return [{ document, references, segments }];
  });
  const referenceCount = sources.reduce((count, source) => count + source.references.length, 0);
  if (referenceCount !== config.sourceReferences.length)
    throw new Error("A sample source reference could not be resolved.");
  // Keep the cover and at least one slide per selected source, even for a shorter target.
  const maximumCount = 1 + sources.reduce((count, source) => count + source.segments.length, 0);
  let extraSlots = Math.max(0, (config.targetSlideCount ?? maximumCount) - 1 - sources.length);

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
        const segments = source.segments.slice(0, 1 + extraSlots);
        extraSlots -= segments.length - 1;

        return {
          id: crypto.randomUUID(),
          title: source.document.fileName.replace(/\.[^.]+$/, ""),
          sourceReferences: source.references,
          slides: segments.map((segment) => {
            const [title, ...description] = segment.text.split("\n");
            return {
              id: crypto.randomUUID(),
              title,
              summary: description.join("\n").trim() || undefined,
              layout: "titleAndContent",
              sourceReferences: [{ ...reference, segmentId: segment.id }],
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

function buildSlide(planned: SlideOutlineSlide, speakerNotes?: string): Slide {
  const base = {
    id: crypto.randomUUID(),
    title: planned.title,
    outlineSlideId: planned.id,
    sourceReferences: planned.sourceReferences,
    speakerNotes,
  };

  switch (planned.layout) {
    case "title":
    case "sectionDivider":
      return { ...base, layout: planned.layout, subtitle: planned.summary };
    case "twoColumn":
      return {
        ...base,
        layout: "twoColumn",
        leftColumn: { heading: "Key idea", content: paragraph(planned.summary ?? planned.title) },
        rightColumn: {
          heading: "Discuss",
          content: paragraph("Explain the key idea in your own words."),
        },
      };
    default:
      return {
        ...base,
        layout: "titleAndContent",
        body: paragraph(planned.summary ?? planned.title),
      };
  }
}

export function expandSyntheticOutline(outline: SlideOutline, theme: SlideThemeId): SlideDeck {
  const deck = SlideDeckSchema.parse({
    id: crypto.randomUUID(),
    title: outline.title,
    aspectRatio: "16:9",
    theme,
    outlineId: outline.id,
    sourceReferences: outline.sourceReferences,
    sections: outline.sections.map((section) => {
      const notes = section.learningObjectives?.join("\n");
      return {
        id: crypto.randomUUID(),
        title: section.title,
        outlineSectionId: section.id,
        learningObjectives: section.learningObjectives,
        sourceReferences: section.sourceReferences,
        slides: section.slides.map((planned, index) =>
          buildSlide(planned, index === 0 ? notes : undefined),
        ),
      };
    }),
  });

  const conformity = checkSlideOutlineConformity(deck, outline);
  if (!conformity.conforms) throw new Error("The sample deck did not match the reviewed outline.");
  return deck;
}
