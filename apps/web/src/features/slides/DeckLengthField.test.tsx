import { useState } from "react";
import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  DeckLengthField,
  LECTURE_LENGTH_PRESETS,
  SHORT_LENGTH_PRESETS,
  type DeckLengthMode,
} from "./DeckLengthField";

function Harness({
  initialMode = "automatic",
  initialCount = 8,
  max,
  limitNote,
  automaticNote,
  disabled = false,
  onCountChange,
}: {
  initialMode?: DeckLengthMode;
  initialCount?: number;
  max?: number;
  limitNote?: string;
  automaticNote?: string;
  disabled?: boolean;
  onCountChange?: (count: number) => void;
}) {
  const [mode, setMode] = useState(initialMode);
  const [slideCount, setSlideCount] = useState(initialCount);
  return (
    <div>
      <DeckLengthField
        mode={mode}
        onModeChange={setMode}
        slideCount={slideCount}
        onSlideCountChange={(next) => {
          onCountChange?.(next);
          setSlideCount(next);
        }}
        max={max}
        limitNote={limitNote}
        automaticNote={automaticNote}
        disabled={disabled}
      />
      <output data-testid="state">{mode === "automatic" ? "auto" : `${mode} ${slideCount}`}</output>
    </div>
  );
}

it("offers three lengths, switches with arrow keys, and ignores modified shortcuts", () => {
  render(<Harness />);
  const group = screen.getByRole("radiogroup", { name: "Deck length" });
  const [automatic, atMost, exact] = screen.getAllByRole("radio") as [
    HTMLElement,
    HTMLElement,
    HTMLElement,
  ];
  expect(automatic).toHaveAccessibleName("Automatic");
  expect(atMost).toHaveAccessibleName("At most");
  expect(atMost).toHaveAccessibleDescription("Sets an upper limit");
  expect(exact).toHaveAccessibleName("Exact");
  // One column on phones, so three choices never overflow 390px.
  expect(group).toHaveClass("grid", "sm:grid-cols-3");
  expect(group).not.toHaveClass("grid-cols-2");
  for (const choice of [automatic, atMost, exact]) expect(choice).toHaveClass("min-h-11");

  expect(automatic).toHaveAttribute("aria-checked", "true");
  expect(automatic).toHaveAttribute("tabindex", "0");
  expect(atMost).toHaveAttribute("tabindex", "-1");
  expect(exact).toHaveAttribute("aria-checked", "false");
  expect(exact).toHaveAttribute("tabindex", "-1");
  expect(screen.queryByText(/up to 100/i)).toBeNull();

  automatic.focus();
  fireEvent.keyDown(automatic, { key: "ArrowRight" });
  expect(atMost).toHaveFocus();
  expect(atMost).toHaveAttribute("aria-checked", "true");
  expect(screen.getByTestId("state")).toHaveTextContent("atMost 8");

  fireEvent.keyDown(atMost, { key: "ArrowRight" });
  expect(exact).toHaveFocus();
  expect(exact).toHaveAttribute("aria-checked", "true");
  expect(screen.getByTestId("state")).toHaveTextContent("exact 8");

  // Browser navigation shortcuts like Alt+Left must not be hijacked.
  const altLeft = createEvent.keyDown(exact, { key: "ArrowLeft", altKey: true });
  fireEvent(exact, altLeft);
  expect(altLeft.defaultPrevented).toBe(false);
  expect(exact).toHaveFocus();
  expect(exact).toHaveAttribute("aria-checked", "true");
  expect(screen.getByTestId("state")).toHaveTextContent("8");

  const ctrlLeft = createEvent.keyDown(exact, { key: "ArrowLeft", ctrlKey: true });
  fireEvent(exact, ctrlLeft);
  expect(ctrlLeft.defaultPrevented).toBe(false);
  expect(exact).toHaveAttribute("aria-checked", "true");

  const metaLeft = createEvent.keyDown(exact, { key: "ArrowLeft", metaKey: true });
  fireEvent(exact, metaLeft);
  expect(metaLeft.defaultPrevented).toBe(false);
  expect(exact).toHaveAttribute("aria-checked", "true");

  fireEvent.keyDown(exact, { key: "ArrowLeft" });
  expect(atMost).toHaveFocus();
  fireEvent.keyDown(atMost, { key: "Home" });
  expect(automatic).toHaveFocus();
  expect(automatic).toHaveAttribute("aria-checked", "true");
  expect(screen.getByTestId("state")).toHaveTextContent("auto");
});

it("sets an upper limit with the same bounds and presets as an exact length", () => {
  const { rerender } = render(<Harness initialMode="atMost" />);
  const input = screen.getByRole("spinbutton", { name: "Maximum slide count" });
  expect(screen.queryByRole("spinbutton", { name: "Exact slide count" })).toBeNull();
  expect(
    screen.getByText("Matches your material and stops at this number. Maximum 100 slides."),
  ).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: /25 slides/ }));
  expect(screen.getByTestId("state")).toHaveTextContent("atMost 25");
  fireEvent.change(input, { target: { value: "145" } });
  expect(screen.getByText("Maximum is 100 slides. This will use 100.")).toBeVisible();
  fireEvent.blur(input);
  expect(input).toHaveValue(100);

  // Switching the kind of length keeps the number.
  fireEvent.click(screen.getByRole("radio", { name: "Exact" }));
  expect(screen.getByRole("spinbutton", { name: "Exact slide count" })).toHaveValue(100);
  fireEvent.click(screen.getByRole("radio", { name: "At most" }));

  rerender(<Harness max={12} limitNote="Funded generation supports up to 12 slides." />);
  fireEvent.click(screen.getByRole("button", { name: /^12 slides/ }));
  expect(
    screen.getByText(
      "Matches your material and stops at this number. Funded generation supports up to 12 slides.",
    ),
  ).toBeVisible();
});

it("lets users choose lecture presets, type multi-digit numbers, and respect 1–100 bounds", () => {
  render(<Harness initialMode="exact" initialCount={8} />);

  for (const preset of LECTURE_LENGTH_PRESETS) {
    const chip = screen.getByRole("button", { name: new RegExp(`^${preset.slides} slides`) });
    fireEvent.click(chip);
    expect(chip).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("spinbutton", { name: "Exact slide count" })).toHaveValue(
      preset.slides,
    );
    expect(screen.getByTestId("state")).toHaveTextContent(String(preset.slides));
  }

  const input = screen.getByRole("spinbutton", { name: "Exact slide count" });

  // Clearing the input stays empty until typing or blur.
  fireEvent.change(input, { target: { value: "" } });
  expect(input).toHaveValue(null);
  expect(screen.getByTestId("state")).toHaveTextContent("60");
  fireEvent.blur(input);
  expect(input).toHaveValue(60);

  // Typing boundary value 1 disables Decrease and uses singular unit.
  fireEvent.change(input, { target: { value: "1" } });
  expect(screen.getByTestId("state")).toHaveTextContent("1");
  expect(screen.getByRole("button", { name: "Decrease slide count" })).toBeDisabled();
  expect(screen.getByText("slide")).toBeVisible();

  // Typing 0 warns and settles to 1 on Enter.
  fireEvent.change(input, { target: { value: "0" } });
  expect(screen.getByText("Minimum is 1 slide. This will use 1.")).toBeVisible();
  expect(input).toHaveAttribute("aria-invalid", "true");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input).toHaveValue(1);
  expect(input).toHaveAttribute("aria-invalid", "false");

  // Incrementing and jumping to boundary value 100 disables Increase.
  fireEvent.click(screen.getByRole("button", { name: "Increase slide count" }));
  expect(input).toHaveValue(2);
  fireEvent.change(input, { target: { value: "100" } });
  expect(screen.getByTestId("state")).toHaveTextContent("100");
  expect(screen.getByRole("button", { name: "Increase slide count" })).toBeDisabled();

  // Exceeding 100 warns and clamps on blur.
  fireEvent.change(input, { target: { value: "145" } });
  expect(screen.getByText("Maximum is 100 slides. This will use 100.")).toBeVisible();
  expect(screen.getByTestId("state")).toHaveTextContent("100");
  fireEvent.blur(input);
  expect(input).toHaveValue(100);
});

it("disables all length controls when disabled is true", () => {
  render(<Harness initialMode="exact" initialCount={25} disabled />);
  expect(screen.getByRole("radio", { name: "Automatic" })).toBeDisabled();
  expect(screen.getByRole("radio", { name: "At most" })).toBeDisabled();
  expect(screen.getByRole("radio", { name: "Exact" })).toBeDisabled();
  expect(screen.getByRole("spinbutton", { name: "Exact slide count" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Decrease slide count" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Increase slide count" })).toBeDisabled();
  expect(screen.getByRole("button", { name: /25 slides/ })).toBeDisabled();
});

it("marks non-integer drafts invalid with a whole-number hint until blur or Enter rounds them", () => {
  render(<Harness initialMode="exact" initialCount={8} />);
  const input = screen.getByRole("spinbutton", { name: "Exact slide count" });

  fireEvent.change(input, { target: { value: "4.6" } });
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByText("Enter a whole number. This will use 5.")).toBeVisible();
  expect(screen.getByTestId("state")).toHaveTextContent("5");

  fireEvent.blur(input);
  expect(input).toHaveValue(5);
  expect(input).toHaveAttribute("aria-invalid", "false");
  expect(screen.getByText("Sets an exact number of slides. Maximum 100 slides.")).toBeVisible();

  fireEvent.change(input, { target: { value: "7.2" } });
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByText("Enter a whole number. This will use 7.")).toBeVisible();

  fireEvent.keyDown(input, { key: "Enter" });
  expect(input).toHaveValue(7);
  expect(input).toHaveAttribute("aria-invalid", "false");
});

it("respects a 12-slide funded cap, filters presets, and preserves saved values above max until edited", () => {
  const onCountChange = vi.fn();
  const limitNote = "Funded generation supports up to 12 slides.";
  const { rerender } = render(
    <Harness
      initialMode="exact"
      initialCount={40}
      max={12}
      limitNote={limitNote}
      onCountChange={onCountChange}
    />,
  );

  // Presets above 12 are never offered; funded-range presets are offered.
  for (const preset of SHORT_LENGTH_PRESETS) {
    expect(
      screen.getByRole("button", { name: new RegExp(`^${preset.slides} slides`) }),
    ).toBeVisible();
  }
  for (const count of [15, 25, 40, 60]) {
    expect(screen.queryByRole("button", { name: new RegExp(`^${count} slides`) })).toBeNull();
  }

  // Saved value 40 is preserved without calling onSlideCountChange.
  const input = screen.getByRole("spinbutton", { name: "Exact slide count" });
  expect(input).toHaveValue(40);
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByTestId("state")).toHaveTextContent("40");
  expect(onCountChange).not.toHaveBeenCalled();
  expect(
    screen.getByText(
      "Saved count is 40 slides, above the 12-slide limit. Lower it to 12 or fewer, or switch to Automatic.",
    ),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Increase slide count" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Decrease slide count" })).toBeEnabled();

  // Blurring without editing does not clobber 40.
  fireEvent.blur(input);
  expect(input).toHaveValue(40);
  expect(onCountChange).not.toHaveBeenCalled();

  // Switching back to max=100 restores normal state with 40 intact.
  rerender(
    <Harness initialMode="exact" initialCount={40} max={100} onCountChange={onCountChange} />,
  );
  expect(input).toHaveValue(40);
  expect(input).toHaveAttribute("aria-invalid", "false");
  expect(screen.getByRole("button", { name: /40 slides.*2-hour lecture/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // Back under max=12, clicking Decrease clamps to 12 and reveals the funded limit note.
  rerender(
    <Harness
      initialMode="exact"
      initialCount={40}
      max={12}
      limitNote={limitNote}
      onCountChange={onCountChange}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Decrease slide count" }));
  expect(onCountChange).toHaveBeenCalledWith(12);
  expect(input).toHaveValue(12);
  expect(input).toHaveAttribute("aria-invalid", "false");
  expect(screen.getByText(`Sets an exact number of slides. ${limitNote}`)).toBeVisible();
});
