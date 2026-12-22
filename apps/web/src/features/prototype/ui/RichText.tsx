import { type ClipboardEvent, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import katex from "katex";
import { Sigma } from "lucide-react";
import { Button, TextArea } from "./Controls";
import { Popover } from "./Overlays";
import { groupEditableText, textPieces } from "./textGroups";

const richFormat = "application/x-paperforge-richtext";
type Part = { text: string; display?: boolean };
export function parseRichText(value: string): Part[] {
  const parts: Part[] = [];
  let plain = "";
  function flush() {
    if (plain) parts.push({ text: plain });
    plain = "";
  }
  for (let i = 0; i < value.length;) {
    if (value[i] === "\\") {
      // Length-prefixed runs keep arbitrary equation bodies (including a
      // trailing backslash or literal dollars) separate from delimiters.
      const run = /^\\([idt])(\d+):/.exec(value.slice(i));
      if (run) {
        const start = i + run[0].length;
        const end = start + Number(run[2]);
        if (end <= value.length) {
          flush();
          const text = value.slice(start, end);
          parts.push(run[1] === "t" ? { text } : { text, display: run[1] === "d" });
          i = end;
          continue;
        }
      }
    }
    if (value.startsWith("\\$", i) || value.startsWith("\\\\", i)) {
      plain += value[i + 1];
      i += 2;
      continue;
    }
    if (value[i] !== "$") {
      plain += value[i++];
      continue;
    }
    const delimiter = value.startsWith("$$", i) ? "$$" : "$";
    let end = i + delimiter.length;
    while (end < value.length && !value.startsWith(delimiter, end))
      end += value.startsWith("\\$", end) ? 2 : 1;
    if (end >= value.length || end === i + delimiter.length) {
      plain += delimiter;
      i += delimiter.length;
      continue;
    }
    flush();
    parts.push({ text: value.slice(i + delimiter.length, end), display: delimiter.length === 2 });
    i = end + delimiter.length;
  }
  flush();
  return parts;
}
function encode({ text, display }: Part) {
  if (display === undefined) return text.replace(/[\\$]/g, "\\$&");
  if (!text || text.includes("$") || text.endsWith("\\"))
    return "\\" + (display ? "d" : "i") + text.length + ":" + text;
  const delimiter = display ? "$$" : "$";
  return delimiter + text + delimiter;
}
export function serialiseRichText(parts: Part[]) {
  return parts
    .map((part, i) =>
      part.display === undefined && (!part.text || (i > 0 && parts[i - 1]?.display === undefined))
        ? "\\t" + part.text.length + ":" + part.text
        : encode(part),
    )
    .join("");
}
function math(text: string, display: boolean) {
  try {
    return katex.renderToString(text, {
      displayMode: display,
      throwOnError: true,
      trust: false,
      maxSize: 12,
      maxExpand: 500,
      strict: "ignore",
    });
  } catch {
    return null;
  }
}
export function RichTextView({
  value,
  className = "",
  wordGroups,
}: {
  value: string;
  className?: string;
  wordGroups?: RegExp;
}) {
  return (
    <span className={"ed-rich " + className}>
      {parseRichText(value).map(({ text, display }, i) => {
        if (display === undefined) {
          return wordGroups
            ? textPieces(text, wordGroups).map(({ text, grouped }, j) =>
                grouped ? (
                  <span className="ed-text-group" key={`${i}-${j}`}>
                    {text}
                  </span>
                ) : (
                  text
                ),
              )
            : text;
        }
        const html = math(text, display);
        return html ? (
          <span
            key={i}
            className={display ? undefined : "ed-formula"}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : (
          <span key={i} className={display ? undefined : "ed-formula"}>
            {text}
          </span>
        );
      })}
    </span>
  );
}
type Editable = {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
  className?: string;
  onEnter?: () => void;
  onEmptyBackspace?: () => void;
  onLeave?: () => void;
};
export function InlineText({
  value,
  label,
  className = "",
  onChange,
  onEnter,
  onEmptyBackspace,
  ...props
}: Editable & Omit<ComponentProps<"input">, "onChange" | "value">) {
  return (
    <input
      type="text"
      aria-label={label}
      value={value}
      className={"ed-inline w-full min-w-0 " + className}
      onChange={(e) => onChange(e.target.value)}
      {...props}
      onKeyDown={(e) => {
        props.onKeyDown?.(e);
        if (e.nativeEvent.isComposing || e.defaultPrevented) return;
        if (e.key === "Enter") {
          e.preventDefault();
          if (onEnter) onEnter();
          else e.currentTarget.blur();
        }
        if (e.key === "Backspace" && !value && onEmptyBackspace) {
          e.preventDefault();
          onEmptyBackspace();
        }
      }}
    />
  );
}
function chip(text: string, display: boolean) {
  const el = document.createElement("span");
  el.setAttribute("role", "button");
  el.tabIndex = 0;
  el.setAttribute("contenteditable", "false");
  el.className = display ? "ed-math" : "ed-math ed-formula";
  el.dataset.latex = text;
  el.dataset.display = String(display);
  el.setAttribute("aria-label", "Edit equation " + text);
  const html = math(text, display);
  if (html) el.innerHTML = html;
  else el.textContent = text;
  return el;
}
function read(node: Node): string {
  if (node instanceof HTMLElement) {
    if (node.dataset.latex !== undefined)
      return encode({ text: node.dataset.latex, display: node.dataset.display === "true" });
    if (node.tagName === "BR") return node.nextSibling ? "\n" : "";
  }
  if (node.nodeType === Node.TEXT_NODE) return encode({ text: node.textContent ?? "" });
  return Array.from(node.childNodes, read).join("");
}
// Chromium treats the final line break as a placeholder and types before it.
function ensureLastLine(el: HTMLElement) {
  const last = el.lastChild;
  if (last?.nodeType === Node.TEXT_NODE && last.textContent?.endsWith("\n"))
    el.append(document.createElement("br"));
}
function caretAfter(node: Node) {
  const range = new Range();
  range.setStartAfter(node);
  range.collapse(true);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
}
function selection(root: HTMLElement) {
  const selected = window.getSelection();
  if (selected?.rangeCount && root.contains(selected.getRangeAt(0).commonAncestorContainer))
    return selected.getRangeAt(0).cloneRange();
  const end = new Range();
  end.selectNodeContents(root);
  end.collapse(false);
  return end;
}
function adjacent(range: Range, back: boolean) {
  const node = range.startContainer;
  const offset = range.startOffset;
  if (node.nodeType === Node.TEXT_NODE && offset !== (back ? 0 : node.textContent?.length)) return;
  let near =
    node.nodeType === Node.TEXT_NODE
      ? ((back ? node.previousSibling : node.nextSibling) ??
        (node.parentElement?.matches(".ed-text-group")
          ? back
            ? node.parentElement.previousSibling
            : node.parentElement.nextSibling
          : null))
      : node.childNodes[offset - (back ? 1 : 0)];
  while (near instanceof Text && !near.length)
    near = back ? near.previousSibling : near.nextSibling;
  if (near instanceof HTMLElement && near.hasAttribute("data-latex")) return near;
}
type Equation = { anchor: HTMLElement; existing?: HTMLElement; range: Range };
function EquationForm({
  existing,
  apply,
  remove,
}: {
  existing?: HTMLElement;
  apply: (text: string, display: boolean) => void;
  remove: () => void;
}) {
  const [latex, setLatex] = useState(existing?.dataset.latex ?? "");
  const [display, setDisplay] = useState(existing?.dataset.display === "true");
  const preview = math(latex, display);
  const input = useRef<HTMLTextAreaElement>(null);
  const shortcuts = [
    ["Fraction", "\\frac{a}{b}"],
    ["Power", "x^{2}"],
    ["Root", "\\sqrt{x}"],
    ["Sum", "\\sum_{i=1}^{n} i"],
    ["Matrix", "\\begin{pmatrix}a & b \\\\ c & d\\end{pmatrix}"],
  ] as const;
  function insert(value: string) {
    const el = input.current;
    if (!el) return;
    const start = el.selectionStart;
    setLatex(latex.slice(0, start) + value + latex.slice(el.selectionEnd));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + value.length, start + value.length);
    });
  }
  const valid = !!latex.trim() && !!preview && !/(^|[^\\])\$/.test(latex);
  return (
    <div className="grid gap-3">
      <TextArea
        ref={input}
        label="Equation in LaTeX"
        className="font-mono"
        rows={2}
        value={latex}
        onChange={(e) => setLatex(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (valid) apply(latex, display);
          }
        }}
        placeholder="x^2 + y^2"
      />
      <div className="flex flex-wrap gap-1">
        {shortcuts.map(([label, value]) => (
          <Button key={label} compact onClick={() => insert(value)}>
            {label}
          </Button>
        ))}
      </div>
      <div
        className="grid min-h-16 items-center overflow-auto rounded-md bg-ed-canvas p-2 text-center"
        aria-live="polite"
      >
        {!latex.trim() ? (
          "Type an equation to preview it"
        ) : valid ? (
          <span className="text-xl" dangerouslySetInnerHTML={{ __html: preview }} />
        ) : (
          <span role="alert" className="text-ed-danger">
            Check the commands and matching braces. Leave out the dollar signs.
          </span>
        )}
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={display} onChange={(e) => setDisplay(e.target.checked)} />
        Show on its own line
      </label>
      <div className="flex justify-end gap-2">
        {existing && (
          <Button variant="ghost" className="text-ed-danger" onClick={remove}>
            Remove
          </Button>
        )}
        <Button disabled={!valid} variant="primary" onClick={() => apply(latex, display)}>
          Apply
        </Button>
      </div>
    </div>
  );
}

export function RichTextField({
  value,
  onChange,
  label,
  placeholder,
  className = "",
  onEnter,
  onEmptyBackspace,
  onLeave,
  multiline = true,
  wordGroups,
}: Editable & { multiline?: boolean; wordGroups?: RegExp }) {
  const root = useRef<HTMLSpanElement>(null);
  const [dock, setDock] = useState<Element | null>(null);
  const last = useRef<string | undefined>(undefined);
  const saved = useRef<Range | null>(null);
  const inline = useRef<HTMLElement | null>(null);
  const [equation, setEquation] = useState<Equation | null>(null);
  // React never owns the editable descendants. Replace them only on external changes.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || last.current === value) return;
    const focused = document.activeElement === el;
    el.replaceChildren(
      ...parseRichText(value).map(({ text, display }) =>
        display === undefined ? document.createTextNode(text) : chip(text, display),
      ),
    );
    if (wordGroups) groupEditableText(el, wordGroups);
    ensureLastLine(el);
    saved.current = null;
    inline.current = null;
    last.current = value;
    if (focused && el.lastChild)
      caretAfter(
        el.lastChild instanceof HTMLBRElement ? el.lastChild.previousSibling! : el.lastChild,
      );
  }, [value, wordGroups]);
  function emit(el: HTMLElement, composing = false) {
    if (
      !el.textContent &&
      el.querySelectorAll("br").length <= 1 &&
      !el.querySelector("[data-latex]")
    )
      el.replaceChildren();
    if (wordGroups && !composing) groupEditableText(el, wordGroups);
    last.current = read(el);
    onChange(last.current);
  }
  function discreteEdit(el: HTMLElement) {
    // A paste, line break or equation edit must not absorb typing on either side.
    el.dispatchEvent(new Event("paperforge:edit-boundary", { bubbles: true }));
    emit(el);
    el.dispatchEvent(new Event("paperforge:edit-boundary", { bubbles: true }));
  }
  function insert(node: Node, range: Range) {
    const el = root.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    range.deleteContents();
    const end = node instanceof DocumentFragment ? node.lastChild : node;
    if (!end) return;
    range.insertNode(node);
    const group = end.parentElement?.closest(".ed-text-group");
    if (group) group.replaceWith(...group.childNodes);
    if (end.nextSibling instanceof Text && !end.nextSibling.length) end.nextSibling.remove();
    ensureLastLine(el);
    caretAfter(end);
    discreteEdit(el);
  }
  function copy(e: ClipboardEvent<HTMLElement>) {
    const range = selection(e.currentTarget);
    if (range.collapsed) return;
    e.preventDefault();
    const encoded = read(range.cloneContents());
    e.clipboardData.setData(richFormat, encoded);
    e.clipboardData.setData(
      "text/plain",
      parseRichText(encoded)
        .map((part) => part.text)
        .join(""),
    );
    if (e.type === "cut") {
      range.deleteContents();
      discreteEdit(e.currentTarget);
    }
  }
  function typed(el: HTMLElement, event: Event) {
    const previous = inline.current;
    inline.current = null;
    if (event instanceof InputEvent && event.inputType === "insertText" && !event.isComposing) {
      const range = selection(el);
      const { startContainer: node, startOffset: offset } = range;
      if (range.collapsed && node instanceof Text) {
        if (
          previous &&
          offset === 1 &&
          node.previousSibling === previous &&
          /^\d/.test(node.data)
        ) {
          previous.replaceWith(document.createTextNode("$" + previous.dataset.latex + "$"));
        } else if (event.data === "$" && !/^\d/.test(node.data.slice(offset))) {
          const match = /(?<![\\$])\$([^$\r\n]+)\$$/.exec(node.data.slice(0, offset));
          const latex = match?.[1];
          if (match && latex && latex === latex.trim() && math(latex, false)) {
            const formula = chip(latex, false);
            range.setStart(node, match.index);
            insert(formula, range);
            inline.current = formula;
            return;
          }
        }
      }
    }
    emit(el, event instanceof InputEvent && event.isComposing);
  }
  function edit(el: HTMLElement) {
    const range = new Range();
    range.selectNode(el);
    setEquation({ existing: el, anchor: root.current ?? el, range });
  }
  function remove(el: HTMLElement) {
    const marker = document.createTextNode("");
    el.replaceWith(marker);
    root.current?.focus({ preventScroll: true });
    caretAfter(marker);
    if (root.current) discreteEdit(root.current);
  }
  const toolbar =
    dock ?? equation?.anchor.closest("[data-equation-tools]")?.querySelector(".ed-equations");
  const action = (
    <button
      type="button"
      className="ed-insert"
      aria-expanded={!!equation && !equation.existing}
      title="Insert equation (Alt+=)"
      aria-keyshortcuts="Alt+="
      aria-label="Insert equation"
      onBlur={() => setDock(null)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        const el = root.current;
        if (el)
          setEquation({
            anchor: el,
            range: document.activeElement === el ? selection(el) : (saved.current ?? selection(el)),
          });
      }}
    >
      <Sigma size={16} />
    </button>
  );
  return (
    <span className="ed-rich-wrap">
      <span
        ref={root}
        role="textbox"
        aria-label={label}
        aria-multiline={multiline}
        data-placeholder={placeholder}
        contentEditable
        suppressContentEditableWarning
        className={"ed-rich ed-inline " + className}
        onInput={(e) => typed(e.currentTarget, e.nativeEvent)}
        onCompositionEnd={(e) => {
          if (wordGroups) groupEditableText(e.currentTarget, wordGroups);
        }}
        onFocus={(e) =>
          setDock(
            e.currentTarget.closest("[data-equation-tools]")?.querySelector(".ed-equations") ??
              null,
          )
        }
        onBlur={(e) => {
          if (!(e.relatedTarget instanceof Element && e.relatedTarget.closest(".ed-equations")))
            setDock(null);
          saved.current = selection(e.currentTarget);
          if (
            !equation &&
            !(e.relatedTarget instanceof Element && e.relatedTarget.closest(".ed-equations"))
          )
            onLeave?.();
        }}
        onClick={(e) => {
          const existing =
            e.target instanceof Element ? e.target.closest<HTMLElement>("[data-latex]") : null;
          if (existing) {
            e.stopPropagation();
            edit(existing);
          }
        }}
        onCopy={copy}
        onCut={copy}
        onPaste={(e) => {
          e.preventDefault();
          const data = e.clipboardData;
          const parts: Part[] = data.types?.includes(richFormat)
            ? parseRichText(data.getData(richFormat))
            : [{ text: data.getData("text/plain").replace(/\r\n?/g, "\n") }];
          const fragment = document.createDocumentFragment();
          for (const { text, display } of parts) {
            fragment.append(
              display === undefined
                ? document.createTextNode(multiline ? text : text.replaceAll("\n", " "))
                : chip(text, display),
            );
          }
          insert(fragment, selection(e.currentTarget));
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          const el = e.currentTarget;
          if (e.target instanceof HTMLElement && e.target.dataset.latex !== undefined) {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              edit(e.target);
            }
            if (e.key === "Backspace" || e.key === "Delete") {
              e.preventDefault();
              remove(e.target);
            }
            return;
          }
          const range = selection(el);
          if (e.altKey && e.key === "=") {
            e.preventDefault();
            setEquation({ anchor: el, range });
            return;
          }
          if (e.key === "Enter") {
            e.preventDefault();
            if (onEnter && !e.shiftKey) onEnter();
            else if (multiline) insert(document.createTextNode("\n"), range);
            else el.blur();
          }
          if ((e.key === "Backspace" || e.key === "Delete") && range.collapsed) {
            const near = adjacent(range, e.key === "Backspace");
            if (near) {
              e.preventDefault();
              remove(near);
            } else if (!value && e.key === "Backspace" && onEmptyBackspace) {
              e.preventDefault();
              onEmptyBackspace();
            }
          }
        }}
      />
      {toolbar ? createPortal(action, toolbar) : action}
      {equation && (
        <Popover
          anchor={equation.anchor}
          className="w-96"
          label="Equation"
          onClose={() => setEquation(null)}
        >
          <EquationForm
            existing={equation.existing}
            apply={(text, display) => {
              setEquation(null);
              insert(chip(text, display), equation.range);
            }}
            remove={() => {
              setEquation(null);
              if (equation.existing) remove(equation.existing);
            }}
          />
        </Popover>
      )}
    </span>
  );
}
