import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { contentToRichText } from "../../lib/workspace/codecs";
import { OutlineItem, outlineText } from "./OutlineItem";

it.each([
  ["Let $x+y+z=100$ be the total.", 120, "Linear systems", false],
  ["Consider the map from a vector space to itself.", 120, "Linear systems", false],
  ["Let $x=1$ and consider the rest of the question.", 69, "Let", true],
] as const)("chooses an informative outline label for %s", (text, formulaWidth, label, formula) => {
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      if (this.matches(".ed-formula")) return new DOMRect(30, 0, formulaWidth, 18);
      if (this.matches("[aria-hidden] > .ed-outline-stem")) return new DOMRect(0, 0, 300, 20);
      if (this.textContent === "…") return new DOMRect(0, 0, 10, 20);
      return new DOMRect(0, 0, 120, 24);
    });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(0, 0, 200, 20),
  });
  try {
    const { container } = render(
      <OutlineItem number={1} text={text} topic="Linear systems" detail="5 marks" />,
    );
    const visibleStem = container.querySelector(".relative")?.firstElementChild;
    expect(visibleStem?.textContent).toContain(label);
    expect(Boolean(visibleStem?.querySelector(".ed-formula"))).toBe(formula);
  } finally {
    Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
    rect.mockRestore();
  }
});

it("keeps literal code in outline search text and labels, including trailing newlines", () => {
  const text = contentToRichText({
    blocks: [{ type: "codeBlock", text: "\t<code>\n`literal` $x$\n" }],
  });
  expect(outlineText(text)).toBe("<code> `literal` $x$");
  const { container } = render(<OutlineItem number={1} text={text} topic="" detail="2 marks" />);
  expect(container.querySelector(".ed-outline-stem")).toHaveTextContent("<code> `literal` $x$");
});

it("shows code without its backticks in the outline and its tooltip", () => {
  const text = "One ` here\nand `</p>` there `";
  expect(outlineText(text)).toBe("One ` here and </p> there `");
  const { container } = render(<OutlineItem number={1} text={text} topic="" detail="1 mark" />);
  expect(container.querySelector(".ed-outline-stem")).toHaveTextContent(
    "One ` here and </p> there `",
  );
  expect(container.querySelector(".ed-outline-stem code")).toHaveTextContent("</p>");
});
