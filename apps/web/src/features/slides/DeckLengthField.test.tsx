import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { DeckLengthField, LECTURE_LENGTH_PRESETS } from "./DeckLengthField";

function Harness({
  initialAutomatic = true,
  initialCount = 8,
  disabled = false,
}: {
  initialAutomatic?: boolean;
  initialCount?: number;
  disabled?: boolean;
}) {
  const [automatic, setAutomatic] = useState(initialAutomatic);
  const [slideCount, setSlideCount] = useState(initialCount);
  return (
    <div>
      <DeckLengthField
        automatic={automatic}
        onAutomaticChange={setAutomatic}
        slideCount={slideCount}
        onSlideCountChange={setSlideCount}
        disabled={disabled}
      />
      <output data-testid="state">{automatic ? "auto" : String(slideCount)}</output>
    </div>
  );
}

it("renders both options side by side and switches with arrow keys", () => {
  render(<Harness />);
  const automatic = screen.getByRole("radio", { name: "Automatic" });
  const exact = screen.getByRole("radio", { name: "Choose a length" });

  expect(automatic).toHaveAttribute("aria-checked", "true");
  expect(automatic).toHaveAttribute("tabindex", "0");
  expect(exact).toHaveAttribute("aria-checked", "false");
  expect(exact).toHaveAttribute("tabindex", "-1");
  expect(screen.queryByText(/up to 100/i)).toBeNull();

  automatic.focus();
  fireEvent.keyDown(automatic, { key: "ArrowRight" });
  expect(exact).toHaveFocus();
  expect(exact).toHaveAttribute("aria-checked", "true");
  expect(screen.getByTestId("state")).toHaveTextContent("8");

  fireEvent.keyDown(exact, { key: "ArrowLeft" });
  expect(automatic).toHaveFocus();
  expect(automatic).toHaveAttribute("aria-checked", "true");
  expect(screen.getByTestId("state")).toHaveTextContent("auto");
});

it("lets users choose lecture presets, type multi-digit numbers, and respect 1–100 bounds", () => {
  render(<Harness initialAutomatic={false} initialCount={8} />);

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
  render(<Harness initialAutomatic={false} initialCount={25} disabled />);
  expect(screen.getByRole("radio", { name: "Automatic" })).toBeDisabled();
  expect(screen.getByRole("radio", { name: "Choose a length" })).toBeDisabled();
  expect(screen.getByRole("spinbutton", { name: "Exact slide count" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Decrease slide count" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Increase slide count" })).toBeDisabled();
  expect(screen.getByRole("button", { name: /25 slides/ })).toBeDisabled();
});
