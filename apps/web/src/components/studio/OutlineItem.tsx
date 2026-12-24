import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { inlineSegments } from "@paperforge/shared";
import { parseRichText, RichTextView, serialiseRichText } from "./RichText";

const symbols: Record<string, string> = {
  times: "×",
  cdot: "·",
  to: "→",
  rightarrow: "→",
  le: "≤",
  leq: "≤",
  ge: "≥",
  geq: "≥",
  ne: "≠",
  neq: "≠",
  lambda: "λ",
  theta: "θ",
  Theta: "Θ",
  Omega: "Ω",
  Delta: "Δ",
  alpha: "α",
  beta: "β",
  infty: "∞",
  sqrt: "√",
  sum: "Σ",
  pi: "π",
  left: "",
  right: "",
  text: "",
  mathrm: "",
  mathbf: "",
  mathbb: "",
  quad: " ",
  qquad: " ",
};
export function outlineText(value: string) {
  return (
    inlineSegments(parseRichText(value), ({ display, text, code }) =>
      !code && display === undefined ? text : undefined,
    )
      .flatMap(({ pieces }) => pieces)
      .map(({ run: { display, text: latex, code }, text, marker }) =>
        code
          ? latex
          : display === undefined
            ? marker
              ? ""
              : text
            : latex
                .replace(/\\(?:begin|end)\{[a-zA-Z]*matrix\}/g, (tag) =>
                  tag.startsWith("\\begin") ? "[" : "]",
                )
                .replace(/\\\\/g, "; ")
                .replace(/&/g, ", ")
                .replace(/\\(?:d?frac)\{([^{}]*)\}\{([^{}]*)\}/g, "($1)/($2)")
                .replace(/\\([a-zA-Z]+)/g, (_, name: string) => symbols[name] ?? name)
                .replace(/[\\{}]/g, ""),
      )
      .join("")
      .replace(/\s+/g, " ")
      .trim() || "Untitled question"
  );
}
export function OutlineItem({
  number,
  text,
  detail,
  topic,
}: {
  number: number;
  text: string;
  detail: string;
  topic: string;
}) {
  return (
    <span className="flex min-w-0 flex-1 items-start gap-2 py-1.5">
      <span className="min-w-4 shrink-0 font-semibold">{number}.</span>
      <span className="min-w-0 flex-1">
        <OutlineStem text={text} topic={topic} />
        <span className="block text-xs font-normal text-ed-ink-3">{detail}</span>
      </span>
    </span>
  );
}

function hasVisibleWords(element: Element, right: number) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let words = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest(".ed-formula")) continue;
    for (const word of (node.textContent ?? "").matchAll(/[\p{L}\p{N}]+/gu)) {
      range.setStart(node, word.index);
      range.setEnd(node, word.index + word[0].length);
      if (range.getBoundingClientRect().right <= right && ++words >= 4) return true;
    }
  }
  return false;
}

function OutlineStem({ text, topic }: { text: string; topic: string }) {
  const row = useRef<HTMLSpanElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState<{ cut?: number; useTopic?: boolean }>({});
  const parts = useMemo(
    () =>
      parseRichText(text).map(({ text, display, code }) =>
        display === undefined ? { text, code } : { text, display: false },
      ),
    [text],
  );
  const value = serialiseRichText(parts) || "Untitled question";
  useLayoutEffect(() => {
    const line = row.current;
    const probe = measure.current;
    if (!line || !probe) return;
    const [example, ellipsis] = probe.children;
    if (!example || !ellipsis) return;
    const mathParts = parts.flatMap(({ display }, i) => (display === undefined ? [] : [i]));
    const measureStem = () => {
      const bounds = line.getBoundingClientRect();
      const room = bounds.right - ellipsis.getBoundingClientRect().width;
      const overflows = example.getBoundingClientRect().right > bounds.right;
      const math = Array.from(example.querySelectorAll(".ed-formula"));
      const clipped = math.findIndex((formula) => {
        const box = formula.getBoundingClientRect();
        return (
          (overflows && box.right > room) || box.bottom > bounds.bottom || box.top < bounds.top
        );
      });
      const cut = clipped === -1 ? undefined : mathParts[clipped];
      const hasVisibleFormula = math.length > 0 && clipped !== 0;
      const useTopic =
        (overflows || cut !== undefined) && !hasVisibleFormula && !hasVisibleWords(example, room);
      setFit((current) =>
        current.cut === cut && current.useTopic === useTopic ? current : { cut, useTopic },
      );
    };
    measureStem();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureStem);
    observer.observe(line);
    observer.observe(probe);
    document.fonts?.addEventListener("loadingdone", measureStem);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener("loadingdone", measureStem);
    };
  }, [parts]);
  return (
    <span
      ref={row}
      className="relative block h-[1.85em] overflow-hidden leading-[1.75] font-medium"
    >
      {fit.useTopic && topic.trim() ? (
        <span className="block truncate">{topic}</span>
      ) : (
        <RichTextView
          className="ed-outline-stem block truncate"
          value={
            fit.cut === undefined
              ? value
              : serialiseRichText(parts.slice(0, fit.cut)).trimEnd() + "…"
          }
        />
      )}
      <span
        ref={measure}
        aria-hidden
        className="invisible absolute top-0 left-0 flex w-max items-start"
      >
        <RichTextView className="ed-outline-stem block" value={value} />
        <span>…</span>
      </span>
    </span>
  );
}
