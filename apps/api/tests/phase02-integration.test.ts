import { SlideDeckSchema, replaceSlide, replaceSlideSection } from "@paperforge/shared";
import { describe, expect, it } from "vitest";
import { createServiceFixtures, SERVICE_FIXTURE_IDS } from "../src/services/fixtures/index.js";

describe("Phase 02 cross-layer contract integration (PF-02.8)", () => {
  it("preserves a non-default deck theme when replacing a slide or section", () => {
    const { slides } = createServiceFixtures();
    const deck = SlideDeckSchema.parse({ ...slides.deck, theme: "warm-editorial" });
    const replacedSlide = replaceSlide(
      deck,
      SERVICE_FIXTURE_IDS.slides.deckSec1Slide2Id,
      slides.replacementSlide,
      { outline: slides.outline },
    );
    expect(replacedSlide.ok).toBe(true);
    if (replacedSlide.ok) expect(replacedSlide.deck.theme).toBe("warm-editorial");

    const replacedSection = replaceSlideSection(
      deck,
      SERVICE_FIXTURE_IDS.slides.deckSection2Id,
      slides.replacementSection,
      { outline: slides.outline },
    );
    expect(replacedSection.ok).toBe(true);
    if (replacedSection.ok) expect(replacedSection.deck.theme).toBe("warm-editorial");
  });
});
