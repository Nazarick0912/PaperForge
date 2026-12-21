import {
  replaceSlide,
  replaceSlideSection,
  type Slide,
  type SlideContent,
  type SlideDeck,
  type SlideSection,
} from "@paperforge/shared";

const reviewPrompt = "Explain the key idea in your own words.";
const practicePrompt = "Give an example of where you could apply this idea.";

function reviseContent(content: SlideContent): SlideContent {
  const [first, ...rest] = content.blocks;
  const previous =
    first?.type === "paragraph" &&
    first.inlines.length === 1 &&
    first.inlines[0]?.marks?.length === 1 &&
    first.inlines[0].marks[0] === "bold"
      ? first.inlines[0].text
      : undefined;
  const prompt = previous === reviewPrompt ? practicePrompt : reviewPrompt;
  const original = previous === reviewPrompt || previous === practicePrompt ? rest : content.blocks;
  return {
    blocks: [
      { type: "paragraph", inlines: [{ type: "text", text: prompt, marks: ["bold"] }] },
      ...original,
    ],
  };
}

export function simulateSlide(slide: Slide): Slide {
  switch (slide.layout) {
    case "title":
    case "sectionDivider": {
      const [first, ...rest] = (slide.subtitle ?? "").split("\n");
      const prompt = first === reviewPrompt ? practicePrompt : reviewPrompt;
      const excerpt =
        first === reviewPrompt || first === practicePrompt ? rest.join("\n") : slide.subtitle;
      // In sourced mock decks the subtitle contains the instructional excerpt.
      return {
        ...slide,
        subtitle: slide.sourceReferences.length && excerpt ? prompt + "\n" + excerpt : prompt,
      };
    }
    case "titleAndContent":
      return { ...slide, body: reviseContent(slide.body) };
    case "twoColumn":
      return {
        ...slide,
        rightColumn: { ...slide.rightColumn, content: reviseContent(slide.rightColumn.content) },
      };
  }
}

export function regenerateSampleSlide(deck: SlideDeck, slide: Slide) {
  return replaceSlide(deck, slide.id, simulateSlide(slide));
}

export function regenerateSampleSection(deck: SlideDeck, section: SlideSection) {
  return replaceSlideSection(deck, section.id, {
    ...section,
    slides: section.slides.map(simulateSlide),
  });
}
