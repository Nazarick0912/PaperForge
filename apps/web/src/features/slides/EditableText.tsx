import {
  useLayoutEffect,
  useRef,
  type ClipboardEvent,
  type CSSProperties,
  type RefObject,
} from "react";
import { slidePresentation, type SlideParagraph, type TextMark } from "@paperforge/shared";
import {
  copyRows,
  formatRows,
  locate,
  markedText,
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
export type TextTools = {
  editor: HTMLElement;
  selection?: Selection;
  restore: () => void;
  run: (command: Command) => void;
};

const caret = (at: number) => ({ start: at, end: at });

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function snap(value: string, { start, end }: Selection): Selection {
  const segments = graphemes.segment(value);
  const left = segments.containing(start)?.index ?? value.length;
  if (start === end) return caret(left);
  const right = segments.containing(end - 1);
  return { start: left, end: right ? right.index + right.segment.length : value.length };
}

function changedRange(previous: string, next: string) {
  const before = Array.from(graphemes.segment(previous), (part) => part.segment);
  const after = Array.from(graphemes.segment(next), (part) => part.segment);
  let prefix = 0;
  while (prefix < before.length && before[prefix] === after[prefix]) prefix++;
  let tail = 0;
  while (
    tail < Math.min(before.length, after.length) - prefix &&
    before.at(-1 - tail) === after.at(-1 - tail)
  )
    tail++;
  const start = before.slice(0, prefix).join("").length;
  const suffix = before.slice(before.length - tail).join("").length;
  return { start, oldEnd: previous.length - suffix, newEnd: next.length - suffix };
}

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

function revealCaret(el: HTMLElement) {
  const selection = window.getSelection();
  const viewport = window.visualViewport;
  if (!viewport || !selection?.rangeCount || document.activeElement !== el) return;
  const range = selection.getRangeAt(0).cloneRange();
  if (!el.contains(range.endContainer)) return;
  range.collapse(false);
  const rect = range.getBoundingClientRect();
  const line =
    range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
  const bounds = rect.height ? rect : line?.getBoundingClientRect();
  if (!bounds) return;
  const pane = el.closest<HTMLElement>(".ed-slide-scroll");
  const frame = pane?.getBoundingClientRect();
  const top = Math.max(viewport.offsetTop, frame?.top ?? 0),
    bottom = Math.min(viewport.offsetTop + viewport.height, frame?.bottom ?? Infinity);
  if (bounds.top >= top && bounds.bottom <= bottom) return;
  el.scrollIntoView({ block: "nearest" });
  const current = rect.height ? range.getBoundingClientRect() : line!.getBoundingClientRect();
  const delta = current.bottom > bottom ? current.bottom - bottom : Math.min(0, current.top - top);
  if (delta)
    pane?.scrollBy({ top: delta > 0 ? Math.ceil(delta) : Math.floor(delta), behavior: "instant" });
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
      line.append(...runs.map(markedText));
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
  holes,
  autoFocus,
  tools,
  toolbar,
  title,
  required,
  onChange,
  onActive,
}: {
  label: string;
  value: string;
  rich: boolean;
  paragraphs: SlideParagraph[];
  style: CSSProperties;
  holes?: string;
  autoFocus: boolean;
  tools: RefObject<TextTools | null>;
  toolbar: RefObject<HTMLDivElement | null>;
  title: boolean;
  /** Whether the slide can't be saved without this text. */
  required: boolean;
  onChange: (value: string, at: number) => void;
  onActive: (active: boolean) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const pending = useRef<Selection | null>(null);
  const typing = useRef<{ at: number; marks: TextMark[] } | null>(null);
  const composing = useRef<Selection | null>(null);
  const painted = useRef("");
  const previous = useRef("");
  const rows = rowsOf(value, rich);
  const full = rows.map(text).join("\n");
  const signature = JSON.stringify(paragraphs);
  function selection() {
    return snap(full, readSelection(root.current!));
  }
  function restore() {
    const el = root.current!;
    const range = toolbar.current?.contains(document.activeElement)
      ? tools.current?.selection
      : undefined;
    el.focus({ preventScroll: true });
    if (range) select(el, snap(full, range));
  }
  function copy(e: ClipboardEvent<HTMLDivElement>) {
    const range = selection();
    if (range.start === range.end) return;
    e.preventDefault();
    copyRows(e.clipboardData, rows, range);
    if (e.type === "cut") insert(range, [plainRow("")], true);
  }
  function apply(next: Row[], range: Selection, discrete = false) {
    const el = root.current!;
    const boundary = () =>
      el.dispatchEvent(new Event("paperforge:edit-boundary", { bubbles: true }));
    if (discrete) boundary();
    let nextValue = serialize(next, rich);
    if (title && !nextValue.trim()) {
      nextValue = "Untitled";
      range = { start: 0, end: nextValue.length };
    }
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
    range = snap(full, range);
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
    restore();
    const range = selection();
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

  function edit(action: string, range = selection()) {
    range = snap(full, range);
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
      const external = previous.current !== full && !pending.current;
      let range = pending.current ?? readSelection(el);
      if (external && document.activeElement === el) {
        range =
          title && full === "Untitled"
            ? { start: 0, end: full.length }
            : caret(changedRange(previous.current, full).newEnd);
      }
      if (external) typing.current = null;
      draw(el, paragraphs);
      painted.current = signature;
      if (document.activeElement === el) {
        select(el, snap(full, range));
        revealCaret(el);
      }
      pending.current = null;
    }
    previous.current = full;
    if (tools.current?.editor === el) tools.current = { ...tools.current, restore, run };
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
      revealCaret(el);
    }
    viewport?.addEventListener("resize", reveal);
    return () => {
      viewport?.removeEventListener("resize", reveal);
      if (tools.current?.editor === el) tools.current = null;
    };
  }, [tools]);

  return (
    <div
      ref={root}
      className="slide-text"
      role="textbox"
      aria-multiline="true"
      aria-label={label}
      aria-required={required}
      contentEditable
      suppressContentEditableWarning
      spellCheck
      style={!full && holes ? ({ ...style, "--handle-holes": holes } as CSSProperties) : style}
      data-placeholder={!full ? label : undefined}
      onFocus={(e) => {
        if (!toolbar.current?.contains(e.relatedTarget)) typing.current = null;
        if (rich) tools.current = { editor: e.currentTarget, restore, run };
        onActive(true);
        e.currentTarget.scrollIntoView?.({ block: "nearest" });
      }}
      onBlur={(e) => {
        if (
          toolbar.current?.contains(e.relatedTarget) &&
          tools.current?.editor === e.currentTarget
        ) {
          tools.current.selection = selection();
          return;
        }
        typing.current = null;
        tools.current = null;
        onActive(false);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || composing.current) return;
        const key = e.key.toLowerCase();
        if (key === "tab" && rich && !e.shiftKey && toolbar.current) {
          e.preventDefault();
          toolbar.current.querySelector("button")?.focus();
          return;
        }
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
      onCompositionStart={() => {
        composing.current = selection();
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
        const { start, oldEnd, newEnd } = changedRange(previous, after);
        typed(
          { start: logicalOffset(start), end: logicalOffset(oldEnd) },
          after.slice(start, newEnd),
        );
      }}
      onCopy={copy}
      onCut={copy}
      onPaste={(e) => {
        e.preventDefault();
        insert(selection(), pasteRows(e.clipboardData, rich), true);
      }}
      onDrop={(e) => e.preventDefault()}
    />
  );
}
