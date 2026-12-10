import type { Slide, SlideContent } from "@paperforge/shared";
import { Columns2, FileText, MessageCircleQuestion, SeparatorHorizontal } from "lucide-react";

function slideBase(title: string) {
  return { id: crypto.randomUUID(), title, sourceReferences: [] };
}

function paragraph(text: string): SlideContent {
  return { blocks: [{ type: "paragraph", inlines: [{ type: "text", text }] }] };
}

export const slidePresets = [
  {
    label: "Start with a question",
    icon: MessageCircleQuestion,
    create: (): Slide => ({
      ...slideBase("What do you notice?"),
      layout: "titleAndContent",
      body: paragraph("Ask learners to share an observation and explain their reasoning."),
    }),
  },
  {
    label: "Title and content",
    icon: FileText,
    create: (): Slide => ({
      ...slideBase("Key idea"),
      layout: "titleAndContent",
      body: paragraph("Explain the main idea here."),
    }),
  },
  {
    label: "Two-column comparison",
    icon: Columns2,
    create: (): Slide => ({
      ...slideBase("Compare two ideas"),
      layout: "twoColumn",
      leftColumn: { heading: "First idea", content: paragraph("Describe the first idea.") },
      rightColumn: { heading: "Second idea", content: paragraph("Describe the second idea.") },
    }),
  },
  {
    label: "Section divider",
    icon: SeparatorHorizontal,
    create: (): Slide => ({ ...slideBase("Next topic"), layout: "sectionDivider" }),
  },
] as const;
