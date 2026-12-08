import {
  checkSlideOutlineConformity,
  SlideGenerationConfigSchema,
  sourceReferenceResolves,
} from "@paperforge/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { SlidesPage } from "./SlidesPage";
import {
  draftSyntheticOutline,
  expandSyntheticOutline,
  syntheticSources,
} from "./synthetic-outline";

function openWorkflow() {
  render(
    <MemoryRouter>
      <SlidesPage />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Create a deck" }));
}

function enterDeckTitle(value: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Deck title" }), { target: { value } });
}

describe("Slide outline workflow", () => {
  it("requires a source and a title and rejects an invalid target slide count", () => {
    openWorkflow();
    fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));
    expect(screen.getByText("Select at least one sample source.")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Deck title" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );

    fireEvent.click(screen.getByRole("checkbox", { name: "Reading data.pdf" }));
    enterDeckTitle("Compare everyday data");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Deck title" })).not.toHaveAttribute("aria-invalid");
    const count = screen.getByRole("textbox", { name: "Target slide count" });
    fireEvent.change(count, { target: { value: "2.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));
    expect(count).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Target slide count must be a positive safe integer")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Confirm and preview" })).toBeNull();

    fireEvent.change(count, { target: { value: "3" } });
    expect(count).not.toHaveAttribute("aria-invalid");
  });

  it("applies reviewed outlines and the separately chosen theme to the generated preview", () => {
    openWorkflow();
    enterDeckTitle("Compare everyday data");
    fireEvent.change(screen.getByRole("textbox", { name: "Topic focus" }), {
      target: { value: "Data literacy" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Intended audience" }), {
      target: { value: "First-year students" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Learning objectives" }), {
      target: { value: "Interpret rates\nCompare samples" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Target slide count" }), {
      target: { value: "3" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Reading data.pdf" }));
    const partial = screen.getByRole("checkbox", { name: /Comparing rates.docx/ });
    fireEvent.click(partial);
    expect(screen.getByText(/An embedded chart is unavailable/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));

    expect(screen.getByRole("heading", { name: "Review outline" })).toHaveFocus();
    expect(screen.getByText(/First-year students/)).toBeVisible();
    expect(screen.getByText(/An embedded chart is unavailable/)).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("3 planned slides");
    expect(screen.queryByRole("article")).toBeNull();

    const section = within(screen.getByRole("group", { name: "Section 2" }));
    const plannedSlide = within(section.getByRole("group", { name: "Slide 1" }));
    fireEvent.change(section.getByRole("textbox", { name: "Section title" }), {
      target: { value: "Checking comparisons" },
    });
    fireEvent.change(plannedSlide.getByRole("textbox", { name: "Slide title" }), {
      target: { value: "Choose a useful comparison" },
    });
    fireEvent.change(plannedSlide.getByRole("textbox", { name: "Summary" }), {
      target: { value: "Compare the same group over time." },
    });
    fireEvent.change(plannedSlide.getByRole("combobox", { name: "Layout" }), {
      target: { value: "twoColumn" },
    });
    fireEvent.click(section.getByRole("button", { name: "Add slide to section 2" }));
    expect(screen.getByRole("status")).toHaveTextContent("4 planned slides");
    fireEvent.click(screen.getByRole("radio", { name: "Deep Navy" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and preview" }));

    expect(screen.getByRole("heading", { name: "Deck preview" })).toHaveFocus();
    expect(screen.getByText("Deep Navy")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("Slide 1 of 4");
    expect(screen.getByText("Data literacy")).toBeVisible();
    expect(screen.getByRole("region", { name: "Speaker notes" })).toHaveTextContent(
      "Interpret rates Compare samples",
    );

    const contents = within(screen.getByRole("navigation", { name: "Deck contents" }));
    expect(contents.getByRole("heading", { name: "Checking comparisons" })).toBeVisible();
    fireEvent.click(contents.getByRole("button", { name: "Choose a useful comparison" }));
    const canvas = screen.getByRole("article", { name: "Choose a useful comparison" });
    expect(canvas.style.backgroundColor).toBe("rgb(11, 24, 50)");
    expect(within(canvas).getByRole("heading", { name: "Key idea" })).toBeVisible();
    expect(within(canvas).getByText("Compare the same group over time.")).toBeVisible();
    expect(contents.getByRole("button", { name: "New slide" })).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Slide design" }));
    fireEvent.click(screen.getByRole("radio", { name: "Warm Editorial" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to outline" }));
    expect(screen.getByRole("radio", { name: "Warm Editorial" })).toBeChecked();
    expect(screen.getByDisplayValue("Choose a useful comparison")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Back to settings" }));
    expect(screen.getByRole("checkbox", { name: /Comparing rates.docx/ })).toBeChecked();
    expect(screen.getByRole("textbox", { name: "Target slide count" })).toHaveValue("3");
    fireEvent.click(screen.getByRole("button", { name: "Resume outline" }));
    expect(screen.getByDisplayValue("Choose a useful comparison")).toBeVisible();
  });

  it("protects the minimum outline structure and keeps invalid titles in the editor", () => {
    openWorkflow();
    enterDeckTitle("Compare everyday data");
    fireEvent.click(screen.getByRole("checkbox", { name: "Reading data.pdf" }));
    fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));
    fireEvent.click(screen.getByRole("button", { name: "Add section" }));
    expect(screen.getByRole("group", { name: "Section 3" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Remove section 3" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove section 2" }));
    expect(screen.getByRole("button", { name: "Remove section 1" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove slide 1 in section 1" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Slide title" }), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm and preview" }));
    expect(screen.getByRole("alert")).toHaveTextContent("every planned slide a title");
    expect(screen.getByRole("textbox", { name: "Slide title" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("keeps saved slide edits when reopening the same confirmed outline", () => {
    openWorkflow();
    enterDeckTitle("Compare everyday data");
    fireEvent.click(screen.getByRole("checkbox", { name: "Reading data.pdf" }));
    fireEvent.click(screen.getByRole("button", { name: "Draft outline" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and preview" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit slide" }));
    const editor = within(screen.getByRole("form", { name: "Edit selected slide" }));
    fireEvent.change(editor.getByRole("textbox", { name: "Slide title" }), {
      target: { value: "Make fair comparisons" },
    });
    fireEvent.click(editor.getByRole("button", { name: "Save slide" }));
    expect(screen.getByRole("article", { name: "Make fair comparisons" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Back to outline" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and preview" }));
    expect(screen.getByRole("article", { name: "Make fair comparisons" })).toBeVisible();
  });

  it("retains permitted source references and produces a canonical conforming deck", () => {
    const [document] = syntheticSources;
    const segment = document?.segments[1];
    if (!document || !segment) throw new Error("Expected a sample document with two segments");
    const reference = { documentId: document.id, segmentId: segment.id };
    const config = SlideGenerationConfigSchema.parse({
      title: "Compare data",
      sourceReferences: [reference],
    });
    const outline = draftSyntheticOutline(config);
    const deck = expandSyntheticOutline(outline, "warm-editorial");

    expect(deck.outlineId).toBe(outline.id);
    expect(deck.theme).toBe("warm-editorial");
    expect(deck.sections.flatMap(({ slides }) => slides.map(({ title }) => title))).toEqual([
      "Compare data",
      "Check the context",
    ]);
    expect(deck.sections[1]?.slides[0]?.sourceReferences).toEqual([reference]);
    expect(sourceReferenceResolves(reference, document)).toBe(true);
    expect(checkSlideOutlineConformity(deck, outline).conforms).toBe(true);
  });
});
