import { SlideDeckSchema } from "@paperforge/shared";

export const sampleDeck = SlideDeckSchema.parse({
  id: "8c130000-3df1-41e2-a458-000000000001",
  title: "Reading Data with Confidence",
  aspectRatio: "16:9",
  theme: "academic-clean",
  sourceReferences: [],
  sections: [
    {
      id: "8c130000-3df1-41e2-a458-000000000002",
      title: "Getting started",
      sourceReferences: [],
      slides: [
        {
          id: "8c130000-3df1-41e2-a458-000000000003",
          layout: "title",
          title: "Reading Data with Confidence",
          subtitle: "A practical introduction to interpreting everyday data",
          speakerNotes:
            "Ask learners where they encountered a number today.\nUse their examples to introduce why context matters.",
          sourceReferences: [],
        },
        {
          id: "8c130000-3df1-41e2-a458-000000000004",
          layout: "sectionDivider",
          title: "Start with a question",
          subtitle: "Decide what you need to know before looking at the numbers.",
          sourceReferences: [],
        },
      ],
    },
    {
      id: "8c130000-3df1-41e2-a458-000000000005",
      title: "Applying the method",
      sourceReferences: [],
      slides: [
        {
          id: "8c130000-3df1-41e2-a458-000000000006",
          layout: "titleAndContent",
          title: "Check the evidence",
          body: {
            blocks: [
              {
                type: "paragraph",
                inlines: [
                  { type: "text", text: "Before drawing a conclusion, " },
                  { type: "text", text: "check the context", marks: ["bold"] },
                  { type: "text", text: "." },
                ],
              },
              {
                type: "unorderedList",
                items: [
                  { inlines: [{ type: "text", text: "Identify what was measured." }] },
                  { inlines: [{ type: "text", text: "Check who was included." }] },
                  { inlines: [{ type: "text", text: "Compare the same time period." }] },
                ],
              },
            ],
          },
          speakerNotes: "Invite learners to name one detail they would need to trust a comparison.",
          sourceReferences: [],
        },
        {
          id: "8c130000-3df1-41e2-a458-000000000007",
          layout: "twoColumn",
          title: "Counts and rates",
          leftColumn: {
            heading: "Count",
            content: {
              blocks: [
                {
                  type: "paragraph",
                  inlines: [{ type: "text", text: "12 learners submitted the activity." }],
                },
              ],
            },
          },
          rightColumn: {
            heading: "Rate",
            content: {
              blocks: [
                {
                  type: "orderedList",
                  items: [
                    { inlines: [{ type: "text", text: "Divide 12 by 20 learners." }] },
                    { inlines: [{ type: "text", text: "Report 60%", marks: ["italic"] }] },
                  ],
                },
              ],
            },
          },
          speakerNotes: "Ask when the count is more useful than the rate, and when the rate helps.",
          sourceReferences: [],
        },
      ],
    },
  ],
});
