import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  AssessmentPresentationProfileSchema,
  DEFAULT_PRESENTATION_PROFILE,
  type AssessmentPresentationProfile,
} from "@paperforge/shared";
import { PaperFormat } from "./PaperFormat";

function mount(quiz = false, initial?: AssessmentPresentationProfile, courseCode = "CAT304") {
  const change = vi.fn();
  function Fields() {
    const [value, setValue] = useState(initial);
    return (
      <PaperFormat
        quiz={quiz}
        courseCode={courseCode}
        value={value}
        onChange={(next, options) => {
          change(AssessmentPresentationProfileSchema.parse(next), options);
          setValue(next);
        }}
      />
    );
  }
  render(<Fields />);
  return change;
}
const input = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

it("applies each preset while preserving the user's language, header and custom label", () => {
  const change = mount();
  expect(screen.getByLabelText("Preset")).toHaveValue("standard");
  expect(change).not.toHaveBeenCalled();
  input("Preset", "formal-examination");
  expect(change.mock.lastCall?.[0]).toMatchObject({
    includeCoverPage: true,
    confidentialityLabel: "CONFIDENTIAL",
    markNotation: "parentheses-marks",
    numberingStyle: "academic-nested",
    runningChrome: {
      pageNumberStyle: "dashed",
      showContinuationMarker: true,
      showCoverPageCount: true,
      showPageNumbers: true,
    },
    writeInSpace: "none",
  });
  expect(screen.getByLabelText("Course code")).toHaveValue("CAT304");
  input("Preset", "mixed-test");
  expect(change.mock.lastCall?.[0]).toMatchObject({
    includeCoverPage: false,
    confidentialityLabel: null,
    writeInSpace: "ruled",
    runningChrome: DEFAULT_PRESENTATION_PROFILE.runningChrome,
  });
  fireEvent.click(screen.getByLabelText("English and Bahasa Melayu labels"));
  input("Confidentiality label", "SULIT");
  input("Course code", "CAT305");
  input("Preset", "formal-examination");
  input("Preset", "objective-test");
  expect(change.mock.lastCall?.[0]).toMatchObject({
    includeCoverPage: false,
    confidentialityLabel: "SULIT",
    markNotation: "parentheses-marks",
    numberingStyle: "standard",
    writeInSpace: "none",
  });
  input("Preset", "standard");
  expect(change.mock.lastCall?.[0]).toEqual({
    ...DEFAULT_PRESENTATION_PROFILE,
    confidentialityLabel: "SULIT",
    languageMode: "bilingual-en-ms",
    headerMeta: { courseCode: "CAT305" },
  });
});

it("keeps raw whitespace while typing, commits only valid lines and clears empty metadata", () => {
  const change = mount();
  input("Confidentiality label", "  ");
  expect(change).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Confidentiality label")).toHaveValue("  ");
  fireEvent.blur(screen.getByLabelText("Confidentiality label"));
  expect(screen.getByLabelText("Confidentiality label")).toHaveValue("");
  fireEvent.click(screen.getByText("Header details"));
  const instructions = screen.getByLabelText("Instructions");
  input("Instructions", "  Read first \n\n  Show work\n");
  expect(instructions).toHaveValue("  Read first \n\n  Show work\n");
  expect(change.mock.lastCall?.[0].headerMeta).toEqual({
    instructions: ["Read first", "Show work"],
  });
  input("Instructions", "a".repeat(505));
  fireEvent.blur(instructions);
  expect(instructions).toHaveValue("a".repeat(505));
  expect(change).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Use up to 20 lines of 500 characters each.")).toBeVisible();
  input("Instructions", "  \n\n ");
  expect(instructions).toHaveValue("  \n\n ");
  expect(change.mock.lastCall?.[0]).not.toHaveProperty("headerMeta");
  input("Institution", "Bad\u0000text");
  fireEvent.blur(screen.getByLabelText("Institution"));
  expect(screen.getByLabelText("Institution")).toHaveValue("Bad\u0000text");
  expect(change).toHaveBeenCalledTimes(2);
});

it("does not resurrect a rejected edit after external undo and redo", () => {
  const field = (text: string) => (
    <PaperFormat
      value={{ ...DEFAULT_PRESENTATION_PROFILE, headerMeta: { institution: text } }}
      onChange={vi.fn()}
    />
  );
  const { rerender } = render(field("First"));
  input("Institution", "Bad\u0000text");
  rerender(field("Second"));
  expect(screen.getByLabelText("Institution")).toHaveValue("Second");
  rerender(field("First"));
  expect(screen.getByLabelText("Institution")).toHaveValue("First");
});

it("disables page number style while keeping the selected style", () => {
  mount();
  input("Page number style", "dashed");
  const pageNumbers = screen.getByLabelText("Page numbers");
  const style = screen.getByLabelText("Page number style");
  fireEvent.click(pageNumbers);
  expect(style).toBeDisabled();
  expect(style).toHaveValue("dashed");
  fireEvent.click(pageNumbers);
  expect(style).toBeEnabled();
  expect(style).toHaveValue("dashed");
});

it("fills in the document's course code for every preset and keeps it cleared once cleared", () => {
  const change = mount();
  fireEvent.click(screen.getByText("Header details"));
  const code = () => screen.getByLabelText("Course code");
  expect(code()).toHaveValue("CAT304");
  for (const preset of ["formal-examination", "mixed-test", "objective-test", "standard"]) {
    input("Preset", preset);
    expect(code()).toHaveValue("CAT304");
    expect(change.mock.lastCall?.[0]).not.toHaveProperty("headerMeta");
  }
  input("Course code", "");
  expect(change.mock.lastCall?.[0].headerMeta).toEqual({ courseCode: null });
  for (const preset of ["formal-examination", "standard"]) {
    input("Preset", preset);
    expect(code()).toHaveValue("");
    expect(change.mock.lastCall?.[0].headerMeta).toEqual({ courseCode: null });
  }
  input("Course code", "CAT305");
  expect(change.mock.lastCall?.[0].headerMeta).toEqual({ courseCode: "CAT305" });
  // Typing the document's own code follows the document again.
  input("Course code", "CAT304 ");
  expect(change.mock.lastCall?.[0]).not.toHaveProperty("headerMeta");
  expect(code()).toHaveValue("CAT304 ");
  fireEvent.blur(code());
  expect(code()).toHaveValue("CAT304");
});

it("remembers an explicit clear even when the document has no course code yet", () => {
  const change = mount(false, undefined, "");
  fireEvent.click(screen.getByText("Header details"));
  input("Course code", "WEB 101");
  input("Course code", "");
  expect(change.mock.lastCall?.[0].headerMeta).toEqual({ courseCode: null });
});

it("offers continuous numbering for exams and keeps the choice when the preset changes", () => {
  const change = mount();
  const box = screen.getByLabelText("Continue question numbers across sections");
  expect(box).not.toBeChecked();
  input("Preset", "mixed-test");
  expect(change.mock.lastCall?.[0]).not.toHaveProperty("continuousNumbering");
  for (const on of [true, false]) {
    fireEvent.click(box);
    expect(change.mock.lastCall?.[0].continuousNumbering).toBe(on);
    input("Preset", on ? "formal-examination" : "standard");
    expect(change.mock.lastCall?.[0].continuousNumbering).toBe(on);
  }
});

it("does not offer section numbering for a quiz", () => {
  mount(true);
  expect(screen.queryByLabelText("Continue question numbers across sections")).toBeNull();
});
