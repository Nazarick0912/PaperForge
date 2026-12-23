import { slidePresentation, SlideSchema } from "@paperforge/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SlidePreview } from "./SlidePreview";

describe("Slide preview overflow", () => {
  it("previews each physical export page and keeps the last dense list item visible", () => {
    const slide = SlideSchema.parse({
      id: crypto.randomUUID(),
      title: "Classroom observation checklist",
      layout: "titleAndContent",
      sourceReferences: [],
      body: {
        blocks: [
          {
            type: "orderedList",
            items: Array.from({ length: 30 }, (_, index) => ({
              inlines: [
                { type: "text", text: `Checkpoint ${index + 1}. Record one piece of evidence.` },
              ],
            })),
          },
        ],
      },
    });
    const pages = slidePresentation.layout(slide, "academic-clean");
    expect(pages.length).toBeGreaterThan(1);
    const canvas = () => within(screen.getByRole("article", { name: slide.title }));
    render(<SlidePreview slide={slide} theme="academic-clean" textSize="standard" />);
    expect(screen.getByRole("status")).toHaveTextContent(`PPTX page 1 of ${pages.length}`);
    expect(canvas().getByText("Checkpoint 1. Record one piece of evidence.")).toBeVisible();
    for (let index = 1; index < pages.length; index += 1) {
      fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    }
    expect(canvas().getByText("Checkpoint 30. Record one piece of evidence.")).toBeVisible();
    expect(canvas().getByText("30.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
  });
});
