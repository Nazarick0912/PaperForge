import { SlideDeckSchema } from "@paperforge/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { sampleDeck } from "./sample-deck";
import { SlidesPage } from "./SlidesPage";

function renderSlidesPage() {
  render(
    <MemoryRouter initialEntries={["/slides?mode=sample"]}>
      <SlidesPage />
    </MemoryRouter>,
  );
}

describe("Sample slide deck preview", () => {
  it("uses a valid 16:9 deck with two sections and all four layouts", () => {
    const deck = SlideDeckSchema.parse(sampleDeck);
    expect(deck.aspectRatio).toBe("16:9");
    expect(deck.theme).toBe("academic-clean");
    expect(deck.sections).toHaveLength(2);
    expect(deck.sections.flatMap((section) => section.slides.map((slide) => slide.layout))).toEqual(
      ["title", "sectionDivider", "titleAndContent", "twoColumn"],
    );
  });

  it("renders each layout and its structured content when selected from the deck contents", () => {
    renderSlidesPage();
    const contents = within(screen.getByRole("navigation", { name: "Deck contents" }));

    const cover = within(screen.getByRole("article", { name: "Reading Data with Confidence" }));
    expect(cover.getByText("A practical introduction to interpreting everyday data")).toBeVisible();

    fireEvent.click(contents.getByRole("button", { name: "Start with a question" }));
    const divider = within(screen.getByRole("article", { name: "Start with a question" }));
    expect(
      divider.getByText("Decide what you need to know before looking at the numbers."),
    ).toBeVisible();

    fireEvent.click(contents.getByRole("button", { name: "Check the evidence" }));
    const body = within(screen.getByRole("article", { name: "Check the evidence" }));
    expect(body.getByText("check the context").closest("strong")).not.toBeNull();
    expect(body.getByRole("list").tagName).toBe("UL");
    expect(body.getAllByRole("listitem")).toHaveLength(3);

    fireEvent.click(contents.getByRole("button", { name: "Counts and rates" }));
    const comparison = within(screen.getByRole("article", { name: "Counts and rates" }));
    expect(comparison.getByRole("heading", { name: "Count" })).toBeVisible();
    expect(comparison.getByRole("heading", { name: "Rate" })).toBeVisible();
    expect(comparison.getByText("12 learners submitted the activity.")).toBeVisible();
    expect(comparison.getByRole("list").tagName).toBe("OL");
    expect(comparison.getByText("Report 60%").closest("em")).not.toBeNull();
  });

  it("applies the selected font pairing and keeps the preview size while changing slides", () => {
    renderSlidesPage();
    fireEvent.click(screen.getByRole("button", { name: "Slide design" }));
    const picker = within(screen.getByRole("group", { name: "Slide theme" }));
    expect(picker.getAllByRole("radio")).toHaveLength(4);
    fireEvent.click(picker.getByRole("radio", { name: "Deep Navy" }));
    fireEvent.click(screen.getByRole("radio", { name: "Large" }));

    const cover = screen.getByRole("article", { name: "Reading Data with Confidence" });
    expect(cover.style.fontFamily).toContain("Segoe UI");
    expect(within(cover).getByRole("heading", { level: 3 }).style.fontFamily).toContain(
      "Trebuchet MS",
    );
    expect(
      within(cover).getByText("A practical introduction to interpreting everyday data").style
        .fontSize,
    ).toBe("3.125cqw");

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("radio", { name: "Large" })).toBeChecked();
    expect(
      screen.getByRole("article", { name: "Start with a question" }).style.fontFamily,
    ).toContain("Segoe UI");
  });

  it("updates position and selection while navigating across sections", () => {
    renderSlidesPage();
    const contents = within(screen.getByRole("navigation", { name: "Deck contents" }));
    const previous = screen.getByRole("button", { name: "Previous" });
    const next = screen.getByRole("button", { name: "Next" });
    const cover = contents.getByRole("button", { name: "Reading Data with Confidence" });

    expect(previous).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Slide 1 of 4");
    expect(cover).toHaveAttribute("aria-current", "true");

    fireEvent.click(next);
    fireEvent.click(next);
    expect(screen.getByRole("status")).toHaveTextContent("Slide 3 of 4");
    expect(cover).not.toHaveAttribute("aria-current");
    expect(contents.getByRole("button", { name: "Check the evidence" })).toHaveAttribute(
      "aria-current",
      "true",
    );

    fireEvent.click(next);
    expect(next).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Slide 4 of 4");

    fireEvent.click(previous);
    expect(next).toBeEnabled();
    expect(screen.getByRole("article", { name: "Check the evidence" })).toBeVisible();
  });

  it("shows only the selected slide's notes and preserves line breaks", () => {
    renderSlidesPage();
    const notes = within(screen.getByRole("region", { name: "Speaker notes" }));
    const coverNotes = notes.getByText(/Ask learners where they encountered a number today/);
    expect(coverNotes.textContent).toBe(
      "Ask learners where they encountered a number today.\nUse their examples to introduce why context matters.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(notes.getByText("This slide has no speaker notes.")).toBeVisible();
    expect(notes.queryByText(/Ask learners where they encountered a number today/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(notes.getByText(/Invite learners to name one detail/)).toBeVisible();
  });
});
