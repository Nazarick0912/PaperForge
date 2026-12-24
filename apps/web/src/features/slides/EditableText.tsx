import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from "react";
import { slidePresentation, type SlideParagraph, type TextMark } from "@paperforge/shared";
import {
  formatRows,
  locate,
  marksAt,
  pasteRows,
  plainRows,
  plainRow,
  rowsOf,
  serialize,
  spliceRows,
  text,
  type Row,
  type Selection,
} from "./slideEditing";
import "./slideText.css";

type Command = Parameters<typeof formatRows>[2];
export type TextTools = { run: (command: Command) => void };

const caret = (at: number) => ({ start: at, end: at });

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function offset(root: HTMLElement, node: Node, at: number) {
  if (node === root) {
    const line = root.children[at] as HTMLElement | undefined;
    if (line) return Number(line.dataset.start);
    const last = root.lastElementChild as HTMLElement | null;
    return Number(last?.dataset.start ?? 0) + (last?.textContent.length ?? 0);
  }
  const line = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
    "[data-start]",
  );
  const range = new Range();
  range.selectNodeContents(line ?? root);
  range.setEnd(node, at);
  return Number(line?.dataset.start ?? 0) + range.toString().length;
}

function readSelection(root: HTMLElement): Selection {
  const selection = window.getSelection();
  if (selection?.rangeCount) {
    const range = selection.getRangeAt(0);
    if (root.contains(range.commonAncestorContainer))
      return {
        start: offset(root, range.startContainer, range.startOffset),
        end: offset(root, range.endContainer, range.endOffset),
      };
  }
  return caret(offset(root, root, root.children.length));
}

function point(root: HTMLElement, at: number): [Node, number] {
  const lines = Array.from(root.querySelectorAll<HTMLElement>("[data-start]"));
  const line = [...lines].reverse().find((l) => Number(l.dataset.start) <= at) ?? lines[0];
  if (!line) return [root, 0];
  let pos = Math.max(0, at - Number(line.dataset.start));
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let last: Text | undefined;
  while (walker.nextNode()) {
    last = walker.currentNode as Text;
    if (pos <= last.length) return [last, pos];
    pos -= last.length;
  }
  return last ? [last, last.length] : [line, 0];
}

function select(root: HTMLElement, range: Selection) {
  window.getSelection()?.setBaseAndExtent(...point(root, range.start), ...point(root, range.end));
}

function draw(root: HTMLElement, paragraphs: SlideParagraph[]) {
  const nodes = paragraphs.flatMap(({ lines, lineStarts, indent, list }, p) =>
    lines.map((runs, i) => {
      const line = document.createElement("div");
      line.dataset.start = String(lineStarts[i]);
      line.style.paddingLeft = scale(indent);
      if (i === 0 && p > 0) line.style.marginTop = scale(paragraphs[p - 1]!.gapAfter);
      if (list && !i) {
        line.dataset.marker = list.type === "orderedList" ? list.number + "." : "•";
        if (runs[0]?.marks?.includes("bold")) line.className = "font-bold-marker";
      }
      for (const { text, marks } of runs) {
        let node: Node = document.createTextNode(text);
        for (const mark of marks ?? []) {
          const tag = document.createElement(mark === "bold" ? "strong" : "em");
          tag.appendChild(node);
          node = tag;
        }
        line.append(node);
      }
      if (!runs.length) line.append(document.createElement("br"));
      return line;
    }),
  );
  root.replaceChildren(...nodes);
}

export const scale = (points: number) => (100 * points) / slidePresentation.width + "cqw";

export function EditableText({
  label,
  value,
  rich,
  paragraphs,
  style,
  autoFocus,
  tools,
  onChange,
  onActive,
}: {
  label: string;
  value: string;
  rich: boolean;
  paragraphs: SlideParagraph[];
  style: CSSProperties;
  autoFocus: boolean;
  tools: RefObject<TextTools | null>;
  onChange: (value: string, at: number) => void;
  onActive: (active: boolean) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const pending = useRef<Selection | null>(null);
  const typing = useRef<{ at: number; marks: TextMark[] } | null>(null);
  const composing = useRef<Selection | null>(null);
  const painted = useRef("");
  const rows = rowsOf(value, rich);
  const full = rows.map(text).join("\n");
  const signature = JSON.stringify(paragraphs);
  function apply(next: Row[], range: Selection, discrete = false) {
    const el = root.current!;
    const boundary = () =>
      el.dispatchEvent(new Event("paperforge:edit-boundary", { bubbles: true }));
    if (discrete) boundary();
    const nextValue = serialize(next, rich);
    if (nextValue === value) {
      draw(el, paragraphs);
      select(el, range);
    } else {
      pending.current = range;
      onChange(nextValue, range.end);
    }
    if (discrete) boundary();
  }

  function insert(range: Selection, parts: Row[], discrete = false) {
    if (!parts.length) return;
    const end = range.start + parts.map(text).join("\n").length;
    if (typing.current?.at === range.start && !discrete) typing.current.at = end;
    else typing.current = null;
    apply(spliceRows(rows, range, parts), caret(end), discrete);
  }

  function typed(range: Selection, data: string) {
    const marks =
      typing.current?.at === range.start ? typing.current.marks : marksAt(rows, range.start);
    insert(range, [plainRow(data, marks)]);
  }

  function run(command: Command) {
    const el = root.current!;
    const range = readSelection(el);
    if (range.start === range.end && (command === "bold" || command === "italic")) {
      const at = range.start;
      const current = typing.current?.at === at ? typing.current.marks : marksAt(rows, at);
      typing.current = {
        at,
        marks: current.includes(command)
          ? current.filter((m) => m !== command)
          : [...current, command],
      };
      return;
    }
    apply(formatRows(rows, range, command), range, true);
  }

  function edit(action: string, range = readSelection(root.current!)) {
    const { start, end } = range;
    const { row, at, index } = locate(rows, start);
    if (action === "insertParagraph" || action === "insertLineBreak") {
      if (!rich || action === "insertLineBreak") insert(range, [plainRow("\n")], true);
      else insert(range, [plainRow(""), { list: row.list, inlines: [] }], true);
      return true;
    }
    const back = action === "deleteContentBackward";
    if (!back && action !== "deleteContentForward") return false;
    if (start === end) {
      if (back && !at && row.list && !text(row)) {
        if (index > 0) range.start--;
        else {
          run(row.list.type);
          return true;
        }
      } else if (back && start > 0) {
        range.start = graphemes.segment(full).containing(start - 1)!.index;
      } else if (!back && end < full.length) {
        const next = graphemes.segment(full).containing(end)!;
        range.end = next.index + next.segment.length;
      } else return true;
    }
    insert(range, [plainRow("")]);
    return true;
  }

  useLayoutEffect(() => {
    const el = root.current!;
    if (!composing.current && (signature !== painted.current || pending.current)) {
      const range = pending.current ?? readSelection(el);
      draw(el, paragraphs);
      painted.current = signature;
      if (document.activeElement === el) select(el, range);
      pending.current = null;
    }
    if (document.activeElement === el && rich) tools.current = { run };
    function before(e: InputEvent) {
      if (!e.cancelable || composing.current || e.isComposing) return;
      const target = e.getTargetRanges?.()[0];
      const range = target
        ? {
            start: offset(el, target.startContainer, target.startOffset),
            end: offset(el, target.endContainer, target.endOffset),
          }
        : readSelection(el);
      if (e.inputType === "insertText" || e.inputType === "insertReplacementText") {
        const data = e.data ?? e.dataTransfer?.getData("text/plain");
        if (data == null) return;
        e.preventDefault();
        typed(range, data);
      } else if (e.inputType.startsWith("delete") && range.start !== range.end) {
        e.preventDefault();
        insert(range, [plainRow("")]);
      } else if (edit(e.inputType, range)) e.preventDefault();
    }
    el.addEventListener("beforeinput", before);
    return () => el.removeEventListener("beforeinput", before);
  });

  useLayoutEffect(() => {
    if (autoFocus) root.current?.focus();
  }, [autoFocus]);

  useLayoutEffect(() => {
    const el = root.current!;
    const viewport = window.visualViewport;
    function reveal() {
      if (document.activeElement === el) el.scrollIntoView({ block: "nearest" });
    }
    viewport?.addEventListener("resize", reveal);
    return () => viewport?.removeEventListener("resize", reveal);
  }, []);

  return (
    <div
      ref={root}
      className="slide-text"
      role="textbox"
      aria-multiline="true"
      aria-label={label}
      aria-required={label === "Slide title" || rich}
      contentEditable
      suppressContentEditableWarning
      spellCheck
      style={style}
      data-placeholder={!full ? label : undefined}
      onFocus={(e) => {
        if (rich) tools.current = { run };
        onActive(true);
        e.currentTarget.scrollIntoView?.({ block: "nearest" });
      }}
      onBlur={() => {
        typing.current = null;
        tools.current = null;
        onActive(false);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || composing.current) return;
        const key = e.key.toLowerCase();
        if (key === "escape") {
          e.preventDefault();
          e.currentTarget.blur();
          return;
        }
        if (e.ctrlKey || e.metaKey) {
          const digit = e.code === "Digit7" ? "7" : e.code === "Digit8" ? "8" : key;
          if (
            rich &&
            (key === "b" || key === "i" || (e.shiftKey && (digit === "7" || digit === "8")))
          ) {
            e.preventDefault();
            run(
              key === "b"
                ? "bold"
                : key === "i"
                  ? "italic"
                  : digit === "7"
                    ? "orderedList"
                    : "unorderedList",
            );
          }
          return;
        }
        if (key === "enter" && !e.altKey) {
          e.preventDefault();
          edit(e.shiftKey ? "insertLineBreak" : "insertParagraph");
        }
        if (!e.altKey && (key === "backspace" || key === "delete")) {
          e.preventDefault();
          edit(key === "backspace" ? "deleteContentBackward" : "deleteContentForward");
        }
      }}
      onCompositionStart={(e) => {
        composing.current = readSelection(e.currentTarget);
      }}
      onCompositionEnd={(e) => {
        const range = composing.current;
        composing.current = null;
        if (range && e.data) typed(range, e.data);
        else if (range) {
          draw(e.currentTarget, paragraphs);
          select(e.currentTarget, range);
        }
      }}
      onInput={(e) => {
        if (composing.current || (e.nativeEvent as InputEvent).isComposing) return;
        const el = e.currentTarget;
        const lines = Array.from(el.querySelectorAll<HTMLElement>("[data-start]"));
        if (!lines.length) {
          const value = el.textContent;
          const next = plainRows(value, rich);
          apply(next, caret(next.map(text).join("\n").length));
          return;
        }
        const visible = paragraphs.flatMap((p) =>
          p.lines.map((line, i) => ({
            start: p.lineStarts[i]!,
            text: line.map((run) => run.text).join(""),
          })),
        );
        function logicalOffset(at: number) {
          for (const line of visible) {
            if (at <= line.text.length) return line.start + at;
            at -= line.text.length;
          }
          return full.length;
        }
        const previous = visible.map((line) => line.text).join("");
        const after = el.textContent;
        let prefix = 0,
          tail = 0;
        while (prefix < previous.length && previous[prefix] === after[prefix]) prefix++;
        while (
          tail < Math.min(previous.length, after.length) - prefix &&
          previous.at(-1 - tail) === after.at(-1 - tail)
        )
          tail++;
        typed(
          { start: logicalOffset(prefix), end: logicalOffset(previous.length - tail) },
          after.slice(prefix, after.length - tail),
        );
      }}
      onPaste={(e) => {
        e.preventDefault();
        insert(readSelection(e.currentTarget), pasteRows(e.clipboardData, rich), true);
      }}
      onDrop={(e) => e.preventDefault()}
    />
  );
}
