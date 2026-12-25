import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import themeCss from "../../styles/theme.css?raw";
import { clearNotices, toast, useNotices } from "../../lib/workspace/notifications";
import { ItemPill, ItemStrip, ReviewSurface, type ReviewView } from "./ItemReview";
import { RewritePopover } from "./RewritePopover";

const noop = () => {};
function item(phase: "rest" | "writing" | "review", view: ReviewView = "suggested") {
  return (
    <article>
      <button>Elsewhere</button>
      <ReviewSurface phase={phase} view={view} original={<p>Earlier wording</p>}>
        <input aria-label="Question" />
      </ReviewSurface>
      <ItemStrip
        visible={false}
        pill={
          phase === "writing" ? (
            <ItemPill phase="writing" startedAt={0} onCancel={noop} />
          ) : phase === "review" ? (
            <ItemPill phase="review" view={view} onView={noop} onKeep={noop} onRevert={noop} />
          ) : (
            <ItemPill
              phase="rest"
              trigger={
                <RewritePopover current={{}} saveLabels={noop} maxLength={2000} run={noop} />
              }
            />
          )
        }
      />
    </article>
  );
}

it("keeps the editor mounted and makes only the visible comparison accessible", () => {
  const { rerender } = render(item("rest"));
  const editor = screen.getByRole("textbox");
  fireEvent.change(editor, { target: { value: "My edit" } });
  expect(screen.queryByText("Earlier wording")).toBeNull();
  rerender(item("writing"));
  expect(editor.closest("[inert]")).toHaveAttribute("aria-busy", "true");
  rerender(item("review"));
  expect(screen.getByText("Earlier wording").closest("[inert]")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
  expect(screen.getByRole("textbox")).toBe(editor);
  rerender(item("review", "original"));
  expect(screen.getByText("Earlier wording").closest("[inert]")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(editor.closest("[inert]")).toHaveAttribute("aria-hidden", "true");
  rerender(item("rest"));
  expect(screen.getByRole("textbox")).toBe(editor);
  expect(editor).toHaveValue("My edit");
});

it("moves focus from the busy editor to Cancel, compare and Rewrite only when local", () => {
  const { rerender } = render(item("rest"), { reactStrictMode: true });
  screen.getByRole("textbox").focus();
  rerender(item("writing"));
  expect(screen.getByText("Cancel")).toHaveFocus();
  rerender(item("review"));
  expect(screen.getByRole("radio", { name: "Suggested" })).toHaveFocus();
  screen.getByText("Revert").focus();
  rerender(item("rest"));
  expect(screen.getByRole("button", { name: "Rewrite" })).toHaveFocus();
  rerender(item("writing"));
  expect(screen.getByText("Cancel")).toHaveFocus();
  const elsewhere = screen.getByText("Elsewhere");
  elsewhere.focus();
  rerender(item("review"));
  expect(elsewhere).toHaveFocus();
  rerender(item("rest"));
  expect(elsewhere).toHaveFocus();
});

it.each(["Revert", "Keep"])("brings Rewrite back inside the scrolling sheet after %s", (action) => {
  const sheet = (phase: "review" | "rest") => (
    <div style={{ overflowY: "auto" }} data-testid="sheet">
      {item(phase)}
    </div>
  );
  const { rerender } = render(sheet("review"));
  const scroller = screen.getByTestId("sheet");
  const strip = screen.getByText(action).closest(".ed-item-strip")!;
  vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 500, 400));
  const top = action === "Revert" ? -50.5 : 700.5;
  scroller.scrollTop = 300;
  vi.spyOn(strip, "getBoundingClientRect").mockReturnValue(new DOMRect(0, top, 500, 34));
  screen.getByText(action).focus();
  rerender(sheet("rest"));
  expect(screen.getByRole("button", { name: "Rewrite" })).toHaveFocus();
  expect(scroller.scrollTop).toBe(action === "Revert" ? 149 : 535);
  expect(window.scrollY).toBe(0);
});

it("times from the given start and leaves the live announcement alone between phases", () => {
  vi.useFakeTimers();
  try {
    const cancel = vi.fn();
    render(<ItemPill phase="writing" startedAt={Date.now() - 6000} onCancel={cancel} />);
    expect(screen.getByText("6s")).toBeVisible();
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(/^Rewriting…$/);
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByText("8s")).toHaveAttribute("aria-hidden", "true");
    expect(status).toHaveTextContent(/^Rewriting…$/);
    fireEvent.click(screen.getByText("Cancel"));
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("allows keyboard comparison and revert while Keep is disabled", () => {
  const onView = vi.fn(),
    onKeep = vi.fn(),
    onRevert = vi.fn();
  render(
    <ItemPill
      phase="review"
      view="original"
      onView={onView}
      onKeep={onKeep}
      onRevert={onRevert}
      keepDisabled
    />,
  );
  const original = screen.getByRole("radio", { name: "Original", checked: true });
  fireEvent.keyDown(original, { key: "ArrowLeft" });
  expect(onView).toHaveBeenCalledWith("suggested");
  fireEvent.click(screen.getByText("Keep"));
  expect(onKeep).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Revert"));
  expect(onRevert).toHaveBeenCalledOnce();
});

it("exposes error details with separate retry and dismiss actions", () => {
  const retry = vi.fn(),
    dismiss = vi.fn();
  render(
    <ItemStrip
      visible
      pill={<ItemPill phase="error" message="Missing source" onRetry={retry} onDismiss={dismiss} />}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Couldn't rewrite" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Missing source");
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  fireEvent.click(screen.getByText("Try again"));
  fireEvent.click(screen.getByText("Dismiss"));
  expect(retry).toHaveBeenCalledOnce();
  expect(dismiss).toHaveBeenCalledOnce();
});

it("preserves existing notice timings and accepts an explicit undo duration", () => {
  const { result } = renderHook(useNotices);
  act(() => {
    toast("Saved");
    toast("Uploaded", noop, "Open source");
    toast("Rewrite reverted", noop, "Undo", 8000);
  });
  expect(result.current.map((n) => n.duration)).toEqual([3000, 8000, 8000]);
  act(clearNotices);
});

it("reveals the focused review controls above a previous Undo without moving the notice", () => {
  const sheet = (phase: "writing" | "review") => (
    <div className="ed-studio">
      <div style={{ overflowY: "auto" }} data-testid="sheet">
        {item(phase)}
      </div>
      <div className="ed-toaster">Rewrite reverted</div>
    </div>
  );
  const { rerender } = render(sheet("writing"));
  const scroller = screen.getByTestId("sheet");
  const strip = screen.getByText("Cancel").closest(".ed-item-strip")!;
  const toast = screen.getByText("Rewrite reverted");
  vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 185, 390, 659));
  vi.spyOn(strip, "getBoundingClientRect").mockReturnValue(new DOMRect(24, 690, 342, 34));
  vi.spyOn(toast, "getBoundingClientRect").mockReturnValue(new DOMRect(81, 704, 228, 60));
  screen.getByText("Cancel").focus();
  rerender(sheet("review"));
  expect(screen.getByRole("radio", { name: "Suggested" })).toHaveFocus();
  expect(scroller.scrollTop).toBeGreaterThanOrEqual(20);
  expect(window.scrollY).toBe(0);
});

it("renders an optional review note outside the non-wrapping review actions container", () => {
  const { container, rerender } = render(
    <ItemPill phase="review" view="suggested" onView={noop} onKeep={noop} onRevert={noop} />,
  );
  expect(container.querySelector(".ed-item-review-note")).toBeNull();
  const initialActions = container.querySelector<HTMLElement>(".ed-item-pill-actions");
  expect(initialActions).not.toBeNull();
  expect(within(initialActions!).getByRole("radiogroup", { name: "Compare" })).toBeVisible();
  expect(within(initialActions!).getByRole("button", { name: "Revert" })).toBeVisible();
  expect(within(initialActions!).getByRole("button", { name: "Keep" })).toBeVisible();

  rerender(
    <ItemPill
      phase="review"
      view="suggested"
      onView={noop}
      onKeep={noop}
      onRevert={noop}
      note={
        <>
          <span aria-hidden="true">Cognitive level: Understand → Apply</span>
          <span className="sr-only">Cognitive level: Understand to Apply</span>
        </>
      }
    />,
  );
  const note = container.querySelector<HTMLElement>(".ed-item-review-note");
  const actions = container.querySelector<HTMLElement>(".ed-item-pill-actions");
  expect(note).not.toBeNull();
  expect(actions).not.toBeNull();
  expect(actions!.contains(note)).toBe(false);
  expect(screen.getByText("Cognitive level: Understand → Apply")).toBeVisible();
  expect(screen.getByText("Cognitive level: Understand to Apply")).toBeInTheDocument();
  expect(within(actions!).getByRole("radio", { name: "Suggested", checked: true })).toBeVisible();
  expect(within(actions!).getByRole("button", { name: "Revert" })).toBeVisible();
  expect(within(actions!).getByRole("button", { name: "Keep" })).toBeVisible();
});

it("keeps review action buttons non-wrapping and touch-separated from wrapped sources", () => {
  const pillRule = themeCss.match(/^\.ed-item-pill\s*\{([^}]*)\}/m)?.[1] ?? "";
  const actionsRule = themeCss.match(/^\.ed-item-pill-actions\s*\{([^}]*)\}/m)?.[1] ?? "";
  const touchBlock =
    themeCss.match(/@media \(hover: none\), \(width < 640px\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const touchStripGap = Number(
    touchBlock.match(/\.ed-item-strip\s*\{[^}]*row-gap:\s*(\d+)px/)?.[1] ?? 0,
  );

  expect(pillRule).toMatch(/flex-wrap:\s*nowrap/);
  expect(pillRule).not.toMatch(/flex-wrap:\s*wrap/);
  expect(actionsRule).toMatch(/flex-wrap:\s*nowrap/);
  expect(actionsRule).toMatch(/flex-shrink:\s*0/);
  expect(touchStripGap).toBeGreaterThanOrEqual(10);
});
