import type { Slide, SlideContent } from "@paperforge/shared";
import { Columns2, FileText, MessageCircleQuestion, SeparatorHorizontal } from "lucide-react";

function slideBase() {
  return { id: crypto.randomUUID(), title: "", sourceReferences: [] };
}

export function blankSlideContent(): SlideContent {
  return { blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "" }] }] };
}

export const slidePresets: ReadonlyArray<{
  label: string;
  icon: typeof FileText;
  titleHint?: string;
  create: () => Slide;
}> = [
  {
    label: "Start with a question",
    icon: MessageCircleQuestion,
    titleHint: "Enter a question",
    create: (): Slide => ({
      ...slideBase(),
      layout: "titleAndContent",
      body: blankSlideContent(),
    }),
  },
  {
    label: "Title and content",
    icon: FileText,
    create: (): Slide => ({
      ...slideBase(),
      layout: "titleAndContent",
      body: blankSlideContent(),
    }),
  },
  {
    label: "Two-column comparison",
    icon: Columns2,
    create: (): Slide => ({
      ...slideBase(),
      layout: "twoColumn",
      leftColumn: { content: blankSlideContent() },
      rightColumn: { content: blankSlideContent() },
    }),
  },
  {
    label: "Section divider",
    icon: SeparatorHorizontal,
    create: (): Slide => ({ ...slideBase(), layout: "sectionDivider" }),
  },
];
