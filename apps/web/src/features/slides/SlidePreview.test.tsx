import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { sampleDeck } from "./sample-deck";
import { SlidePreview } from "./SlidePreview";

afterEach(() => vi.unstubAllGlobals());

describe("Slide preview overflow", () => {
  it("warns and makes overflowing content keyboard-scrollable until it fits", () => {
    let measure: (() => void) | undefined;
    class TestResizeObserver {
      constructor(callback: () => void) {
        measure = callback;
      }

      observe() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    const slide = sampleDeck.sections[0]?.slides[0];
    if (!slide) throw new Error("Expected a sample slide");
    render(<SlidePreview slide={slide} theme="academic-clean" textSize="large" />);
    const article = screen.getByRole("article", { name: slide.title });
    const canvas = article.firstElementChild;
    if (!canvas || !measure) throw new Error("Expected a measured preview canvas");
    let contentHeight = 240;
    Object.defineProperties(canvas, {
      clientHeight: { value: 180 },
      clientWidth: { value: 320 },
      scrollHeight: { get: () => contentHeight },
      scrollWidth: { value: 320 },
    });

    act(measure);
    expect(screen.getByRole("status")).toHaveTextContent("Some text does not fit the slide.");
    expect(screen.getByRole("region", { name: "Scrollable slide content" })).toHaveAttribute(
      "tabindex",
      "0",
    );

    contentHeight = 180;
    act(measure);
    expect(screen.queryByRole("status")).toBeNull();
    expect(canvas).not.toHaveAttribute("tabindex");
  });
});
