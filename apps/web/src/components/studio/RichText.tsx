import { isStarterText, type StarterField } from "../../lib/workspace/factories";
import {
  Fragment,
  createContext,
  useContext,
  type ReactNode,
  type ClipboardEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { createPortal } from "react-dom";
import katex from "katex";
import { CodeXml, Sigma, Trash2 } from "lucide-react";
import { inlineSegments, type InlinePiece } from "@paperforge/shared";
import { Button, TextArea } from "./Controls";
import { Popover } from "./Overlays";
import { overlapsCode, styleCode, updateCode } from "./editableCode";
import { closeRow, displaysIn, isolate, separateRows, trimBreaks } from "./displayRows";

const richFormat = "application/x-paperforge-richtext";
import {
  codeSections,
  encode,
  parseRichText,
  serialiseRichText,
} from "../../lib/workspace/rich-text";
export { parseRichText, serialiseRichText };
type Part = ReturnType<typeof parseRichText>[number];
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
const plainText = ({ text, display, code }: Part) =>
  !code && display === undefined ? text : undefined;
function viewPiece({ run, text, marker }: InlinePiece<Part>, key: number) {
  if (run.code)
    return (
      <code className="ed-listing" key={key}>
        {run.text}
      </code>
    );
  if (marker) return null;
  if (run.display === undefined) {
    const marked = run.italic ? <em>{text}</em> : text;
    return <Fragment key={key}>{run.bold ? <strong>{marked}</strong> : marked}</Fragment>;
  }
  const html = math(run.text, run.display);
  const className = run.display ? undefined : "ed-formula";
  return html ? (
    <span key={key} className={className} dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <span key={key} className={className}>
      {run.text}
    </span>
  );
}
export function RichTextView({ value, className = "" }: { value: string; className?: string }) {
  return (
    <span className={"ed-rich " + className}>
      {inlineSegments(parseRichText(value), plainText).map(({ code, pieces }, i) => {
        const content = pieces.map(viewPiece);
        return code ? (
          <code key={i} className="ed-code">
            {content}
          </code>
        ) : (
          <Fragment key={i}>{content}</Fragment>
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
function partNode(part: Part) {
  if (part.display !== undefined) return chip(part.text, part.display);
  let node: Node = document.createTextNode(part.text);
  if (part.literal) {
    const span = document.createElement("span");
    span.dataset.literal = "true";
    span.append(node);
    node = span;
  }
  for (const tag of [part.italic && "em", part.bold && "strong"]) {
    if (tag) {
      const wrapper = document.createElement(tag);
      wrapper.append(node);
      node = wrapper;
    }
  }
  return node;
}
function editableContent(parts: Part[], equations: boolean) {
  const fragment = document.createDocumentFragment();
  if (!equations) {
    for (const part of parts) fragment.append(partNode(part));
    return fragment;
  }
  for (const { code, pieces } of inlineSegments(parts, plainText)) {
    const parent = code ? document.createElement("code") : fragment;
    for (const { run, text, marker } of pieces) {
      const node = partNode(run.display === undefined ? { ...run, text } : run);
      if (marker) {
        const span = document.createElement("span");
        span.className = "ed-code-mark";
        span.append(node);
        parent.append(span);
      } else parent.append(node);
    }
    if (parent instanceof HTMLElement) {
      styleCode(parent, true);
      fragment.append(parent);
    }
  }
  return fragment;
}
function read(node: Node, context?: Element | null) {
  const parts: Part[] = [];
  function visit(child: Node, bold: boolean, italic: boolean) {
    if (child instanceof HTMLElement) {
      if (child.dataset.latex !== undefined) {
        parts.push({ text: child.dataset.latex, display: child.dataset.display === "true" });
        return;
      }
      if (child.tagName === "BR") {
        if (child.nextSibling) parts.push({ text: "\n" });
        return;
      }
      bold ||= child.matches("strong,b") || child.style.fontWeight === "bold";
      italic ||= child.matches("em,i") || child.style.fontStyle === "italic";
    }
    if (child instanceof Text && child.data) {
      const literal =
        !!child.parentElement?.closest("[data-literal]") || !!context?.closest("[data-literal]");
      const last = parts.at(-1);
      if (
        last &&
        !!last.literal === literal &&
        last.display === undefined &&
        !!last.bold === bold &&
        !!last.italic === italic
      )
        last.text += child.data;
      else
        parts.push({
          text: child.data,
          ...(literal ? { literal: true } : {}),
          ...(bold ? { bold: true } : {}),
          ...(italic ? { italic: true } : {}),
        });
    }
    for (const nested of child.childNodes) visit(nested, bold, italic);
  }
  visit(node, !!context?.closest("strong,b"), !!context?.closest("em,i"));
  return parts.map(encode).join("");
}
// Chromium treats the final line break as a placeholder and types before it. It has
// no caret position after a final display equation and types at the start of the field.
function ensureLastLine(el: HTMLElement) {
  const last = el.lastChild;
  if (
    (last?.nodeType === Node.TEXT_NODE && last.textContent?.endsWith("\n")) ||
    (last && displaysIn(last).length)
  )
    el.append(document.createElement("br"));
}
function select(range: Range) {
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
}
function caretAfter(node: Node) {
  const range = new Range();
  range.setStartAfter(node);
  range.collapse(true);
  select(range);
}
function selection(root: HTMLElement) {
  const selected = window.getSelection();
  if (selected?.rangeCount && root.contains(selected.getRangeAt(0).commonAncestorContainer))
    return selected.getRangeAt(0).cloneRange();
  const end = new Range();
  end.selectNodeContents(root);
  // Stay on the last line, before its placeholder.
  if (root.lastChild instanceof HTMLBRElement) end.setEndBefore(root.lastChild);
  end.collapse(false);
  return end;
}
function adjacent(range: Range, back: boolean) {
  const node = range.startContainer;
  const offset = range.startOffset;
  if (node.nodeType === Node.TEXT_NODE && offset !== (back ? 0 : node.textContent?.length)) return;
  const beside = (at: Node) => (back ? at.previousSibling : at.nextSibling);
  let near =
    node.nodeType === Node.TEXT_NODE ? beside(node) : node.childNodes[offset - (back ? 1 : 0)];
  for (let at = node; !near && at.parentElement?.closest(".ed-code"); near = beside(at))
    at = at.parentElement;
  while (near instanceof Text && !near.length)
    near = back ? near.previousSibling : near.nextSibling;
  if (near instanceof HTMLElement && near.hasAttribute("data-latex")) return near;
}
type Equation = { anchor: HTMLElement; existing?: HTMLElement; range: Range | StaticRange };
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

const Original = createContext(false);

// A disabled fieldset covers native controls, but not contenteditable or its paste handlers.
export function OriginalQuestion({ children }: { children: ReactNode }) {
  return (
    <Original value={true}>
      <fieldset disabled className="min-w-0">
        {children}
      </fieldset>
    </Original>
  );
}

type RichFieldProps = Editable & {
  multiline?: boolean;
  equations?: boolean;
  codeBlocks?: boolean;
  starterField?: StarterField;
};

export function RichTextField(props: RichFieldProps) {
  const { value, label, onChange, equations = true, codeBlocks = equations, starterField } = props;
  const original = useContext(Original);
  const root = useRef<HTMLSpanElement>(null);
  const focus = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (focus.current === null) return;
    const fields = root.current?.querySelectorAll<HTMLElement>("textarea,[contenteditable=true]");
    fields?.[Math.min(focus.current, fields.length - 1)]?.focus();
    focus.current = null;
  }, [value]);
  if (original || !codeBlocks) return <ProseField {...props} />;
  const sections = codeSections(value);
  let codeNumber = 0;
  function update(index: number, ...replacement: Part[]) {
    const updated = [...sections];
    updated.splice(index, 1, ...replacement);
    onChange(
      updated
        .map((part) => (part.code ? encode(part) : part.text))
        .filter(Boolean)
        .join("\n"),
    );
  }
  function boundary() {
    root.current?.dispatchEvent(new Event("paperforge:edit-boundary", { bubbles: true }));
  }
  return (
    <span className="block min-w-0" ref={root}>
      {sections.map((part, index) => {
        if (part.code) {
          const name = label + " code block " + ++codeNumber;
          return (
            <span key={index} className="ed-listing-field">
              <textarea
                aria-label={name}
                placeholder="Type or paste code"
                rows={Math.min(16, Math.max(3, part.text.split("\n").length))}
                value={part.text}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                onChange={(e) => update(index, { code: true, text: e.target.value })}
              />
              <button
                type="button"
                aria-label={"Remove " + name}
                title="Remove code block"
                onClick={() => {
                  boundary();
                  focus.current = index - 1;
                  update(index);
                }}
              >
                <Trash2 size={16} />
              </button>
            </span>
          );
        }
        return (
          <ProseField
            {...props}
            key={index}
            label={index ? label + " after code " + codeNumber : label}
            placeholder={index ? "Continue writing" : props.placeholder}
            starterField={sections.length === 1 ? starterField : undefined}
            value={part.text}
            onChange={(text) => update(index, { text })}
            addCode={() => {
              boundary();
              const before =
                sections.length === 1 && isStarterText(value, starterField) ? "" : part.text;
              focus.current = index + 1;
              update(index, { text: before }, { code: true, text: "" });
            }}
          />
        );
      })}
    </span>
  );
}

function ProseField({
  value: input,
  onChange,
  label,
  placeholder,
  className = "",
  onEnter,
  onEmptyBackspace,
  onLeave,
  multiline = true,
  equations = true,
  starterField,
  addCode,
}: RichFieldProps & { addCode?: () => void }) {
  const starter = isStarterText(input, starterField);
  const root = useRef<HTMLSpanElement>(null);
  const [dock, setDock] = useState<Element | null>(null);
  const last = useRef<string | undefined>(undefined);
  const refreshCode = useRef(false);
  const editingNodes = useRef<ChildNode[] | null>(null);
  const saved = useRef<StaticRange | null>(null);
  const inline = useRef<HTMLElement | null>(null);
  const [equation, setEquation] = useState<Equation | null>(null);
  // React never owns the editable descendants. Ignore echoes of the field’s own changes.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || last.current === input) return;
    const focused = document.activeElement === el;
    el.replaceChildren(editableContent(parseRichText(starter ? "" : input), equations));
    refreshCode.current = false;
    editingNodes.current = null;
    ensureLastLine(el);
    saved.current = null;
    inline.current = null;
    last.current = input;
    if (focused && el.lastChild)
      caretAfter(
        el.lastChild instanceof HTMLBRElement ? el.lastChild.previousSibling! : el.lastChild,
      );
  }, [input, starter, equations]);
  if (useContext(Original)) {
    return (
      <span
        className="ed-rich-wrap"
        role="textbox"
        aria-label={label}
        aria-readonly="true"
        aria-multiline={multiline}
      >
        <RichTextView value={input} className={"ed-inline " + className} />
      </span>
    );
  }
  function emit(el: HTMLElement) {
    if (
      !el.textContent &&
      el.querySelectorAll("br").length <= 1 &&
      !el.querySelector("[data-latex]")
    )
      el.replaceChildren();
    if (equations) refreshCode.current = updateCode(el);
    last.current = read(el);
    onChange(last.current);
  }
  function discreteEdit(el: HTMLElement) {
    // A paste, line break or equation edit must not absorb typing on either side.
    el.dispatchEvent(new Event("paperforge:edit-boundary", { bubbles: true }));
    emit(el);
    el.dispatchEvent(new Event("paperforge:edit-boundary", { bubbles: true }));
  }
  function insert(node: Node, target: Range | StaticRange) {
    const el = root.current;
    if (!el) return;
    // Live ranges point at the displayed nodes. A saved selection belongs to the
    // original editing nodes, which focus restores before we use its offsets.
    if (target instanceof Range) editingNodes.current = null;
    el.focus({ preventScroll: true });
    const range = target instanceof Range ? target : new Range();
    if (target instanceof StaticRange) {
      range.setStart(target.startContainer, target.startOffset);
      range.setEnd(target.endContainer, target.endOffset);
    }
    range.deleteContents();
    trimBreaks(node);
    const start = node instanceof DocumentFragment ? node.firstChild : node;
    const end = node instanceof DocumentFragment ? node.lastChild : node;
    if (!start || !end) return;
    const displayed = displaysIn(node);
    // A row is easier to follow when typing has not split its text.
    if (displayed.length) el.normalize();
    range.insertNode(node);
    if (end.nextSibling instanceof Text && !end.nextSibling.length) end.nextSibling.remove();
    caretAfter(end);
    if (displayed.length) select(isolate(el, displayed, start, end));
    separateRows(el);
    ensureLastLine(el);
    discreteEdit(el);
  }
  function copy(e: ClipboardEvent<HTMLElement>) {
    const range = selection(e.currentTarget);
    if (range.collapsed) return;
    e.preventDefault();
    const common = range.commonAncestorContainer;
    const encoded = read(
      range.cloneContents(),
      common instanceof Element ? common : common.parentElement,
    );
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
        } else if (equations && event.data === "$" && !/^\d/.test(node.data.slice(offset))) {
          const match = /(?<![\\$])\$([^$\r\n]+)\$$/.exec(node.data.slice(0, offset));
          const latex = match?.[1];
          if (
            match &&
            latex &&
            latex === latex.trim() &&
            !overlapsCode(el, node, match.index, offset) &&
            math(latex, false)
          ) {
            const formula = chip(latex, false);
            range.setStart(node, match.index);
            insert(formula, range);
            inline.current = formula;
            return;
          }
        }
      }
    }
    if (event instanceof InputEvent && !event.isComposing) keepRows(el, event.inputType);
    emit(el);
  }
  /** Typing beside a display equation, or deleting its line break, must not join their rows. */
  function keepRows(el: HTMLElement, inputType: string) {
    if (!/^(insert|delete)/.test(inputType)) return false;
    const range = selection(el);
    const beside = [adjacent(range, true), adjacent(range, false)];
    const added = separateRows(el);
    // The deleted line break is back. Move the caret past it so the key still has an effect.
    const line = added.find(
      (line) =>
        beside.includes(line.previousSibling as HTMLElement) ||
        beside.includes(line.nextSibling as HTMLElement),
    );
    if (line && inputType.startsWith("delete")) {
      if (inputType.endsWith("Forward")) caretAfter(line);
      else {
        range.setStartBefore(line);
        range.collapse(true);
        select(range);
      }
    }
    return added.length > 0;
  }
  function edit(el: HTMLElement) {
    const range = new Range();
    range.selectNode(el);
    setEquation({ existing: el, anchor: root.current ?? el, range });
  }
  function remove(el: HTMLElement) {
    editingNodes.current = null;
    const marker = document.createTextNode("");
    closeRow(el);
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
        data-placeholder={starter ? input.trim() : placeholder}
        contentEditable
        suppressContentEditableWarning
        className={"ed-rich ed-inline " + className}
        onInput={(e) => typed(e.currentTarget, e.nativeEvent)}
        onCompositionEnd={(e) => {
          if (keepRows(e.currentTarget, "insertCompositionText")) emit(e.currentTarget);
        }}
        onFocus={(e) => {
          if (editingNodes.current && e.target === e.currentTarget) {
            e.currentTarget.replaceChildren(...editingNodes.current);
            editingNodes.current = null;
          }
          setDock(
            e.currentTarget.closest("[data-equation-tools]")?.querySelector(".ed-equations") ??
              null,
          );
        }}
        onBlur={(e) => {
          saved.current = new StaticRange(selection(e.currentTarget));
          if (e.relatedTarget instanceof Element && e.relatedTarget.closest(".ed-equations"))
            return;
          setDock(null);
          if (
            equation ||
            (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))
          )
            return;
          if (refreshCode.current && !editingNodes.current) {
            // Show newly paired code at rest. Keep the editing nodes for native Undo on return.
            editingNodes.current = Array.from(e.currentTarget.childNodes);
            e.currentTarget.replaceChildren(
              editableContent(parseRichText(last.current ?? input), equations),
            );
            ensureLastLine(e.currentTarget);
          }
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
          const parts: Part[] =
            equations && data.types?.includes(richFormat)
              ? parseRichText(data.getData(richFormat)).map((part) =>
                  part.code ? { text: part.text } : part,
                )
              : [{ text: data.getData("text/plain").replace(/\r\n?/g, "\n") }];
          if (!parts.some((part) => part.text.length)) return;
          const pasted = parts.map((part) =>
            multiline || part.display !== undefined
              ? part
              : { ...part, text: part.text.replaceAll("\n", " ") },
          );
          insert(editableContent(pasted, equations), selection(e.currentTarget));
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
          if ((e.ctrlKey || e.metaKey) && !e.altKey && ["b", "i"].includes(e.key.toLowerCase())) {
            e.preventDefault();
            const bold = e.key.toLowerCase() === "b";
            if (range.collapsed) {
              document.execCommand?.(bold ? "bold" : "italic");
              return;
            }
            const common = range.commonAncestorContainer;
            const parts = parseRichText(
              read(
                range.cloneContents(),
                common instanceof Element ? common : common.parentElement,
              ),
            );
            const mark = bold ? "bold" : "italic";
            const enable = parts.some((part) => part.display === undefined && !part[mark]);
            const fragment = document.createDocumentFragment();
            for (const part of parts)
              fragment.append(
                partNode(part.display === undefined ? { ...part, [mark]: enable } : part),
              );
            const first = fragment.firstChild,
              last = fragment.lastChild;
            if (!first || !last) return;
            range.deleteContents();
            range.insertNode(fragment);
            // Split enclosing emphasis so selected text can also be unformatted.
            for (
              let wrapper = first.parentElement;
              wrapper && wrapper !== el && wrapper.matches("strong,em,b,i");
              wrapper = first.parentElement
            ) {
              const tail = new Range();
              tail.selectNodeContents(wrapper);
              tail.setStartAfter(last);
              const after = wrapper.cloneNode(false);
              after.appendChild(tail.extractContents());
              const run = new Range();
              run.setStartBefore(first);
              run.setEndAfter(last);
              wrapper.after(run.extractContents(), after);
              if (!wrapper.hasChildNodes()) wrapper.remove();
            }
            range.setStartBefore(first);
            range.setEndAfter(last);
            select(range);
            discreteEdit(el);
            return;
          }
          if (equations && e.altKey && e.key === "=") {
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
            } else if (!el.hasChildNodes() && e.key === "Backspace" && onEmptyBackspace) {
              e.preventDefault();
              onEmptyBackspace();
            }
          }
        }}
      />
      {addCode && (
        <button
          type="button"
          className="ed-insert ed-add-code"
          aria-label={"Add code block to " + label}
          title="Add code block"
          onMouseDown={(event) => event.preventDefault()}
          onClick={addCode}
        >
          <CodeXml size={17} />
        </button>
      )}
      {equations && (toolbar ? createPortal(action, toolbar) : action)}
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
