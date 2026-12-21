import type { SlideDeck } from "@paperforge/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { DeckPreview } from "./DeckPreview";
import { sampleDeck } from "./sample-deck";
import { regenerateSampleSection } from "./slide-revisions";

function PreviewHarness({ onChange }: { onChange: (deck: SlideDeck) => void }) {
  const [deck, setDeck] = useState(sampleDeck);
  return (
    <DeckPreview
      deck={deck}
      onDeckChange={(updated) => {
        onChange(updated);
        setDeck(updated);
      }}
    />
  );
}

function openDeck() {
  const onChange = vi.fn<(deck: SlideDeck) => void>();
  render(<PreviewHarness onChange={onChange} />);
  return onChange;
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function changeField(name: string | RegExp, value: string) {
  fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
}

function slideIdentities(deck: SlideDeck) {
  return deck.sections.map((section) => [
    section.id,
    ...section.slides.map(({ id, layout }) => ({ id, layout })),
  ]);
}

describe("Deck revisions", () => {
  it("keeps column headings, text, and slide identity when converting to one column", () => {
    const onChange = openDeck();
    click("Counts and rates");
    click("Edit slide");
    fireEvent.change(screen.getByRole("combobox", { name: "Layout" }), {
      target: { value: "titleAndContent" },
    });
    click("Save slide");

    const original = sampleDeck.sections[1]?.slides[1];
    const converted = onChange.mock.lastCall?.[0].sections[1]?.slides[1];
    if (original?.layout !== "twoColumn" || converted?.layout !== "titleAndContent")
      throw new Error("Expected a two-column slide converted into title and content");
    expect(converted.id).toBe(original.id);
    expect(converted.speakerNotes).toBe(original.speakerNotes);
    expect(converted.body.blocks).toEqual([
      {
        type: "paragraph",
        inlines: [{ type: "text", text: original.leftColumn.heading, marks: ["bold"] }],
      },
      ...original.leftColumn.content.blocks,
      {
        type: "paragraph",
        inlines: [{ type: "text", text: original.rightColumn.heading, marks: ["bold"] }],
      },
      ...original.rightColumn.content.blocks,
    ]);
  });

  it("inserts an editable preset after the selected slide and duplicates and moves it within the section", () => {
    const onChange = openDeck();
    const contents = within(screen.getByRole("navigation", { name: "Deck contents" }));
    click("Check the evidence");
    expect(contents.getByRole("button", { name: "Move slide up" })).toBeDisabled();
    click("Add slide");
    const presets = within(contents.getByRole("group", { name: "Slide presets" }));
    expect(presets.getAllByRole("button")).toHaveLength(4);
    fireEvent.click(presets.getByRole("button", { name: "Start with a question" }));
    expect(screen.getByPlaceholderText("Enter a question")).toHaveFocus();
    expect(screen.getByPlaceholderText("Enter your text here")).toHaveValue("");
    changeField("Slide title", "What stands out?");
    click("Add slide to deck");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter text");
    expect(contents.getByText("4 slides")).toBeVisible();
    expect(onChange).not.toHaveBeenCalled();
    changeField("Description", "Ask learners to explain their reasoning.");
    click("Add slide to deck");
    expect(contents.getByText("5 slides")).toBeVisible();
    expect(screen.getByRole("article", { name: "What stands out?" })).toHaveTextContent(
      "Ask learners to explain their reasoning.",
    );
    expect(onChange.mock.lastCall?.[0].sections[1]?.slides.map(({ title }) => title)).toEqual([
      "Check the evidence",
      "What stands out?",
      "Counts and rates",
    ]);

    click("Move slide up");
    click("Duplicate slide");

    expect(contents.getByRole("button", { name: "What stands out? (copy)" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    const updated = onChange.mock.lastCall?.[0];
    const slides = updated?.sections[1]?.slides ?? [];
    expect(slides.map(({ title }) => title)).toEqual([
      "What stands out?",
      "What stands out? (copy)",
      "Check the evidence",
      "Counts and rates",
    ]);
    expect(slides[0]?.id).not.toBe(slides[1]?.id);
    expect(updated?.sections[0]).toEqual(sampleDeck.sections[0]);
  });

  it("prompts for a title and description and leaves the deck alone when canceled", () => {
    const onChange = openDeck();
    click("Add slide");
    click("Title and content");
    const editor = within(screen.getByRole("form", { name: "Add a slide" }));
    expect(editor.getByPlaceholderText("Enter a title")).toHaveValue("");
    expect(editor.getByRole("textbox", { name: "Description" })).toHaveValue("");
    changeField("Slide title", "A new lesson");
    click("Cancel");
    expect(screen.queryByRole("form", { name: "Add a slide" })).toBeNull();
    expect(screen.getByText("4 slides")).toBeVisible();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("saves edits to the selected slide while preserving formatting and all sibling content", () => {
    const onChange = openDeck();
    click("Check the evidence");
    click("Edit slide");
    const editor = screen.getByRole("form", { name: "Edit selected slide" });
    expect(within(editor).getByRole("textbox", { name: "Slide title" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Regenerate section" })).toBeDisabled();
    fireEvent.change(within(editor).getByRole("textbox", { name: "Slide title" }), {
      target: { value: "Check the sample" },
    });
    changeField(/Paragraph 1 · part 2/, "check the sample size");
    changeField("Bullet 1", "Identify the unit of measurement.");
    changeField("Speaker notes", "Ask how the sample was chosen.\nDiscuss one limitation.");
    click("Save slide");

    const slide = within(screen.getByRole("article", { name: "Check the sample" }));
    expect(slide.getByText("check the sample size").closest("strong")).not.toBeNull();
    expect(slide.getByText("Identify the unit of measurement.")).toBeVisible();
    expect(screen.getByRole("region", { name: "Speaker notes" })).toHaveTextContent(
      "Ask how the sample was chosen. Discuss one limitation.",
    );
    expect(onChange).toHaveBeenCalledTimes(1);
    const updated = onChange.mock.calls[0]?.[0];
    if (!updated) throw new Error("Expected the edited deck");
    expect(slideIdentities(updated)).toStrictEqual(slideIdentities(sampleDeck));
    expect(updated.sections[0]).toStrictEqual(sampleDeck.sections[0]);
    expect(updated.sections[1]?.slides[1]).toStrictEqual(sampleDeck.sections[1]?.slides[1]);
    expect(sampleDeck.sections[1]?.slides[0]?.title).toBe("Check the evidence");
  });

  it("keeps the deck when an edit fails validation or is canceled", () => {
    const onChange = openDeck();
    click("Counts and rates");
    click("Edit slide");
    fireEvent.change(
      within(screen.getByRole("group", { name: "Right column" })).getByRole("textbox", {
        name: "Item 1",
      }),
      { target: { value: "   " } },
    );
    click("Save slide");
    expect(screen.getByRole("alert")).toBeVisible();
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText("Divide 12 by 20 learners.")).toBeVisible();

    click("Cancel");
    expect(screen.queryByRole("form", { name: "Edit selected slide" })).toBeNull();
    expect(screen.getByRole("article", { name: "Counts and rates" })).toBeVisible();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("adds, formats and reorders blocks and edits the items in a numbered list", () => {
    const onChange = openDeck();
    click("Check the evidence");
    click("Edit slide");
    click("Add paragraph");
    changeField("Paragraph 3", "Review the result.");
    click("Paragraph 3 bold");
    click("Move block 3 up");
    click("Remove block 3");
    click("Add numbered list");
    changeField("Item 1", "Check the source.");
    click("Add list item to block 3");
    changeField("Item 2", "Keep a record.");
    click("Add text part to Item 2");
    changeField("Item 2 · part 2", " Record the date.");
    click("Item 2 · part 2 italic");
    click("Save slide");

    const slide = within(screen.getByRole("article", { name: "Check the evidence" }));
    expect(slide.getByText("Review the result.").closest("strong")).toBeVisible();
    expect(slide.getByText("Record the date.").closest("em")).toBeVisible();
    const edited = onChange.mock.calls[0]?.[0].sections[1]?.slides[0];
    if (edited?.layout !== "titleAndContent") throw new Error("Expected a content slide");
    expect(edited.body.blocks.map(({ type }) => type)).toEqual([
      "paragraph",
      "paragraph",
      "orderedList",
    ]);
    expect(edited.body.blocks[2]).toMatchObject({
      items: [
        expect.anything(),
        { inlines: [{ text: "Keep a record." }, { text: " Record the date.", marks: ["italic"] }] },
      ],
    });
    expect(onChange.mock.calls[0]?.[0].sections[0]).toEqual(sampleDeck.sections[0]);
  });

  it("regenerates only the selected slide and keeps the current selection", () => {
    const onChange = openDeck();
    click("Check the evidence");
    click("Regenerate slide");
    expect(screen.getByText("Explain the key idea in your own words.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Check the evidence" })).toHaveAttribute(
      "aria-current",
      "true",
    );

    const updated = onChange.mock.calls[0]?.[0];
    if (!updated) throw new Error("Expected the regenerated deck");
    expect(slideIdentities(updated)).toStrictEqual(slideIdentities(sampleDeck));
    expect(updated.sections[0]).toStrictEqual(sampleDeck.sections[0]);
    expect(updated.sections[1]?.slides[1]).toStrictEqual(sampleDeck.sections[1]?.slides[1]);

    click("Regenerate slide");
    expect(screen.getByText("Give an example of where you could apply this idea.")).toBeVisible();
    expect(screen.queryByText("Explain the key idea in your own words.")).toBeNull();
  });

  it("regenerates every slide in the selected section and leaves the other section unchanged", () => {
    const onChange = openDeck();
    click("Start with a question");
    click("Regenerate section");
    expect(
      screen.getByText("Simulated regeneration updated all 2 slides in Getting started."),
    ).toBeVisible();
    expect(screen.getByText("Explain the key idea in your own words.")).toBeVisible();
    click("Reading Data with Confidence");
    expect(screen.getByText("Explain the key idea in your own words.")).toBeVisible();

    const updated = onChange.mock.calls[0]?.[0];
    if (!updated) throw new Error("Expected the regenerated deck");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(slideIdentities(updated)).toStrictEqual(slideIdentities(sampleDeck));
    expect(updated.sections[1]).toStrictEqual(sampleDeck.sections[1]);
  });

  it("rejects a section candidate with reordered identities without changing the input deck", () => {
    const [section] = sampleDeck.sections;
    if (!section) throw new Error("Expected a sample section");
    const before = structuredClone(sampleDeck);
    const result = regenerateSampleSection(sampleDeck, {
      ...section,
      slides: [...section.slides].reverse(),
    });
    expect(result).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "SLIDE_ORDER_MISMATCH" })],
    });
    expect(sampleDeck).toStrictEqual(before);
  });
});
