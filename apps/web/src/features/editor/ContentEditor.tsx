import { ArrowDown, ArrowUp, Bold, Italic, Trash2 } from "lucide-react";
import katex from "katex";
import "katex/dist/katex.min.css";
import type { PortableContent, InlineNode, ContentBlock, TextMark } from "@paperforge/shared";
import { move, replace } from "./model";

export function MathText({ latex, displayMode = false }: { latex: string; displayMode?: boolean }) {
  try {
    const __html = katex.renderToString(latex, {
      displayMode,
      throwOnError: true,
      trust: false,
      maxExpand: 500,
      maxSize: 10,
      strict: "ignore",
    });
    return <span dangerouslySetInnerHTML={{ __html }} />;
  } catch {
    return <span className="text-pf-error">Invalid LaTeX — {latex}</span>;
  }
}
function Inlines({ nodes }: { nodes: InlineNode[] }) {
  return nodes.map((n, i) =>
    n.type === "text" ? (
      <span
        key={i}
        className={
          (n.marks?.includes("bold") ? "font-bold " : "") +
          (n.marks?.includes("italic") ? "italic" : "")
        }
      >
        {n.text}
      </span>
    ) : (
      <MathText key={i} latex={n.latex} />
    ),
  );
}
export function Content({ value }: { value?: PortableContent }) {
  return (
    <div className="min-w-0 overflow-auto whitespace-pre-wrap break-words">
      {value?.blocks.map((b, i) => {
        if (b.type === "paragraph")
          return (
            <p key={i}>
              <Inlines nodes={b.inlines} />
            </p>
          );
        if (b.type === "blockMath") return <MathText key={i} latex={b.latex} displayMode />;
        const Tag = b.type === "orderedList" ? "ol" : "ul";
        return (
          <Tag key={i} className={Tag === "ol" ? "ml-6 list-decimal" : "ml-6 list-disc"}>
            {b.items.map((item, j) => (
              <li key={j}>
                <Inlines nodes={item.inlines} />
              </li>
            ))}
          </Tag>
        );
      })}
    </div>
  );
}
export function Controls<T>({
  items,
  index,
  onChange,
  label,
  min = 1,
}: {
  items: T[];
  index: number;
  onChange: (v: T[]) => void;
  label: string;
  min?: number;
}) {
  return (
    <div className="tools">
      {items.length > 1 && (
        <>
          <button
            aria-label={"Move " + label + " up"}
            disabled={!index}
            onClick={() => onChange(move(items, index, -1))}
          >
            <ArrowUp />
          </button>
          <button
            aria-label={"Move " + label + " down"}
            disabled={index === items.length - 1}
            onClick={() => onChange(move(items, index, 1))}
          >
            <ArrowDown />
          </button>
        </>
      )}
      {items.length > min && (
        <button
          aria-label={"Remove " + label}
          onClick={() => onChange(items.filter((_, i) => i !== index))}
        >
          <Trash2 />
        </button>
      )}
    </div>
  );
}
const empty = (): InlineNode => ({ type: "text", text: "" });
export function InlineEditor({
  nodes,
  onChange,
  label,
  min = 1,
}: {
  nodes: InlineNode[];
  onChange: (nodes: InlineNode[]) => void;
  label: string;
  min?: number;
}) {
  return (
    <div className="space-y-1.5">
      {nodes.map((n, i) => {
        const change = (v: InlineNode) => onChange(replace(nodes, i, v));
        const toggle = (mark: TextMark) => {
          if (n.type !== "text") return;
          const marks = n.marks?.includes(mark)
            ? n.marks.filter((m) => m !== mark)
            : [...(n.marks ?? []), mark];
          change(marks.length ? { ...n, marks } : { type: "text", text: n.text });
        };
        return (
          <div key={i} className="flex flex-wrap items-start gap-1">
            <textarea
              className="flex-[1_1_12rem]"
              rows={n.type === "text" ? 2 : 1}
              aria-label={label + (n.type === "text" ? " text " : " inline LaTeX ") + (i + 1)}
              placeholder={n.type === "text" ? "Write text…" : "Inline LaTeX"}
              value={n.type === "text" ? n.text : n.latex}
              onChange={(e) =>
                change(
                  n.type === "text"
                    ? { ...n, text: e.target.value }
                    : { ...n, latex: e.target.value },
                )
              }
            />
            {n.type === "text" && (
              <div className="tools">
                <button
                  aria-label="Bold"
                  aria-pressed={n.marks?.includes("bold") ?? false}
                  onClick={() => toggle("bold")}
                >
                  <Bold />
                </button>
                <button
                  aria-label="Italic"
                  aria-pressed={n.marks?.includes("italic") ?? false}
                  onClick={() => toggle("italic")}
                >
                  <Italic />
                </button>
              </div>
            )}
            <Controls items={nodes} min={min} index={i} onChange={onChange} label="inline" />
          </div>
        );
      })}
      <div className="tools">
        <button onClick={() => onChange([...nodes, empty()])}>+ Text</button>
        <button onClick={() => onChange([...nodes, { type: "inlineMath", latex: "" }])}>
          + Inline math
        </button>
      </div>
    </div>
  );
}
type Props = { label: string; value: PortableContent; onChange: (v: PortableContent) => void };
export function ContentEditor({ label, value, onChange }: Props) {
  const blocks = value.blocks;
  const set = (v: ContentBlock[]) => onChange({ blocks: v });
  return (
    <div className="rich">
      <div className="bar">
        <strong>{label}</strong>
        <select
          aria-label={"Add block to " + label}
          value=""
          onChange={(e) => {
            const type = e.target.value as ContentBlock["type"];
            set([
              ...blocks,
              type === "paragraph"
                ? { type, inlines: [empty()] }
                : type === "blockMath"
                  ? { type, latex: "" }
                  : { type, items: [{ inlines: [empty()] }] },
            ]);
          }}
        >
          <option value="" disabled>
            + Add block
          </option>
          <option value="paragraph">Paragraph</option>
          <option value="blockMath">Block math</option>
          <option value="orderedList">Numbered list</option>
          <option value="unorderedList">Bullet list</option>
        </select>
      </div>
      {blocks.map((b, i) => {
        const update = (v: ContentBlock) => set(replace(blocks, i, v));
        return (
          <div key={i} className="space-y-2">
            {blocks.length > 1 && (
              <div className="bar">
                <small>Block {i + 1}</small>
                <Controls items={blocks} index={i} onChange={set} label="block" />
              </div>
            )}
            {b.type === "paragraph" ? (
              <InlineEditor
                label={label}
                nodes={b.inlines}
                onChange={(inlines) => update({ ...b, inlines })}
              />
            ) : b.type === "blockMath" ? (
              <textarea
                aria-label={label + " block LaTeX"}
                placeholder="Block LaTeX"
                value={b.latex}
                onChange={(e) => update({ ...b, latex: e.target.value })}
              />
            ) : (
              <>
                {b.items.map((item, j) => (
                  <div key={j} className="space-y-1 border-l-2 border-pf-border pl-3">
                    <div className="bar">
                      Item {j + 1}
                      <Controls
                        items={b.items}
                        index={j}
                        label="item"
                        onChange={(items) => update({ ...b, items })}
                      />
                    </div>
                    <InlineEditor
                      nodes={item.inlines}
                      label={label + " item " + (j + 1)}
                      onChange={(inlines) =>
                        update({ ...b, items: replace(b.items, j, { inlines }) })
                      }
                    />
                  </div>
                ))}
                <button
                  onClick={() => update({ ...b, items: [...b.items, { inlines: [empty()] }] })}
                >
                  + List item
                </button>
              </>
            )}
          </div>
        );
      })}
      <Content value={value} />
    </div>
  );
}
export function OptionalContent({
  label,
  value,
  onChange,
}: {
  label: string;
  value?: PortableContent;
  onChange: (v?: PortableContent) => void;
}) {
  return value ? (
    <div>
      <ContentEditor value={value} label={label} onChange={onChange} />
      <button onClick={() => onChange()}>Remove {label.toLowerCase()}</button>
    </div>
  ) : (
    <button onClick={() => onChange({ blocks: [{ type: "paragraph", inlines: [empty()] }] })}>
      + {label}
    </button>
  );
}
