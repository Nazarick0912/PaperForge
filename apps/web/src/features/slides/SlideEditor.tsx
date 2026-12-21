import {
  SlideSchema,
  type Slide,
  type SlideColumn,
  type SlideContent,
  type TextInlineNode,
} from "@paperforge/shared";
import { ArrowDown, ArrowLeftRight, ArrowUp, Bold, Italic } from "lucide-react";
import { useId, useState, type SubmitEvent } from "react";

import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { blankSlideContent } from "./slide-presets";

const fieldClass = "block space-y-1.5 text-sm font-medium";
const textareaClass =
  "block w-full rounded-lg border border-pf-border bg-pf-surface px-3 py-2 text-sm text-pf-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary";

const blankText = (): TextInlineNode => ({ type: "text", text: "" });

function moveItem<T>(items: readonly T[], index: number, destination: number): T[] {
  const next = [...items];
  const [item] = next.splice(index, 1);
  if (item !== undefined) next.splice(destination, 0, item);
  return next;
}

function TextFields({
  label,
  inlines,
  onChange,
}: {
  label: string;
  inlines: TextInlineNode[];
  onChange: (inlines: TextInlineNode[]) => void;
}) {
  function updateInline(index: number, value: TextInlineNode) {
    onChange(inlines.map((inline, position) => (position === index ? value : inline)));
  }

  return (
    <div className="space-y-2">
      {inlines.map((node, index) => {
        const part = inlines.length === 1 ? label : `${label} · part ${index + 1}`;
        return (
          <div key={index} className="space-y-1">
            <label className={fieldClass}>
              <span>{part}</span>
              <textarea
                className={`${textareaClass} ${node.marks?.includes("bold") ? "font-semibold" : ""} ${node.marks?.includes("italic") ? "italic" : ""}`}
                rows={2}
                value={node.text}
                placeholder="Enter your text here"
                onChange={(event) =>
                  updateInline(index, { ...node, text: event.currentTarget.value })
                }
              />
            </label>
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  ["bold", Bold],
                  ["italic", Italic],
                ] as const
              ).map(([mark, Icon]) => {
                const selected = node.marks?.includes(mark) ?? false;
                return (
                  <Button
                    key={mark}
                    size="sm"
                    variant={selected ? "primary" : "secondary"}
                    aria-label={`${part} ${mark}`}
                    aria-pressed={selected}
                    onClick={() => {
                      const marks = selected
                        ? node.marks?.filter((item) => item !== mark)
                        : [...(node.marks ?? []), mark];
                      updateInline(index, { ...node, marks: marks?.length ? marks : undefined });
                    }}
                  >
                    <Icon aria-hidden="true" className="size-4" />
                  </Button>
                );
              })}
              {inlines.length > 1 && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove ${part}`}
                  onClick={() => onChange(inlines.filter((_, position) => position !== index))}
                >
                  Remove part
                </Button>
              )}
            </div>
          </div>
        );
      })}
      <Button
        size="sm"
        variant="ghost"
        aria-label={`Add text part to ${label}`}
        onClick={() => onChange([...inlines, blankText()])}
      >
        + Text part
      </Button>
    </div>
  );
}

function ContentFields({
  content,
  onChange,
}: {
  content: SlideContent;
  onChange: (content: SlideContent) => void;
}) {
  function updateBlock(index: number, block: SlideContent["blocks"][number]) {
    onChange({
      blocks: content.blocks.map((current, position) => (position === index ? block : current)),
    });
  }

  return (
    <div className="space-y-3">
      {content.blocks.map((block, index) => (
        <div key={index} className="space-y-2.5 rounded-lg border border-pf-border p-3">
          {block.type === "paragraph" ? (
            <TextFields
              label={content.blocks.length === 1 ? "Description" : `Paragraph ${index + 1}`}
              inlines={block.inlines}
              onChange={(inlines) => updateBlock(index, { ...block, inlines })}
            />
          ) : (
            <fieldset className="min-w-0 space-y-2.5 rounded-lg border border-pf-border px-3 pb-3">
              <legend className="px-1 text-xs font-semibold text-pf-muted">
                {block.type === "orderedList" ? "Numbered list" : "Bulleted list"}
              </legend>
              {block.items.map((item, itemIndex) => (
                <div key={itemIndex} className="space-y-1">
                  <TextFields
                    label={`${block.type === "orderedList" ? "Item" : "Bullet"} ${itemIndex + 1}`}
                    inlines={item.inlines}
                    onChange={(inlines) =>
                      updateBlock(index, {
                        ...block,
                        items: block.items.map((current, position) =>
                          position === itemIndex ? { ...current, inlines } : current,
                        ),
                      })
                    }
                  />
                  {block.items.length > 1 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove item ${itemIndex + 1} in block ${index + 1}`}
                      onClick={() =>
                        updateBlock(index, {
                          ...block,
                          items: block.items.filter((_, at) => at !== itemIndex),
                        })
                      }
                    >
                      Remove item
                    </Button>
                  )}
                </div>
              ))}
              <Button
                size="sm"
                variant="secondary"
                aria-label={`Add list item to block ${index + 1}`}
                onClick={() =>
                  updateBlock(index, {
                    ...block,
                    items: [...block.items, { inlines: [blankText()] }],
                  })
                }
              >
                Add list item
              </Button>
            </fieldset>
          )}
          <div className="flex flex-wrap items-center gap-1 border-t border-pf-border pt-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={index === 0}
              aria-label={`Move block ${index + 1} up`}
              onClick={() => onChange({ blocks: moveItem(content.blocks, index, index - 1) })}
            >
              <ArrowUp aria-hidden="true" className="size-4" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={index === content.blocks.length - 1}
              aria-label={`Move block ${index + 1} down`}
              onClick={() => onChange({ blocks: moveItem(content.blocks, index, index + 1) })}
            >
              <ArrowDown aria-hidden="true" className="size-4" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={content.blocks.length === 1}
              aria-label={`Remove block ${index + 1}`}
              onClick={() => onChange({ blocks: content.blocks.filter((_, at) => at !== index) })}
            >
              Remove block
            </Button>
          </div>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            onChange({ blocks: [...content.blocks, { type: "paragraph", inlines: [blankText()] }] })
          }
        >
          Add paragraph
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            onChange({
              blocks: [
                ...content.blocks,
                { type: "unorderedList", items: [{ inlines: [blankText()] }] },
              ],
            })
          }
        >
          Add bulleted list
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            onChange({
              blocks: [
                ...content.blocks,
                { type: "orderedList", items: [{ inlines: [blankText()] }] },
              ],
            })
          }
        >
          Add numbered list
        </Button>
      </div>
    </div>
  );
}

function ColumnFields({
  label,
  column,
  onChange,
}: {
  label: string;
  column: SlideColumn;
  onChange: (column: SlideColumn) => void;
}) {
  return (
    <fieldset className="min-w-0 space-y-3 rounded-lg border border-pf-border p-3">
      <legend className="px-1 text-sm font-semibold">{label}</legend>
      <label className={fieldClass}>
        <span>Heading</span>
        <Input
          value={column.heading ?? ""}
          placeholder="Enter a heading (optional)"
          onChange={(event) => onChange({ ...column, heading: event.currentTarget.value })}
        />
      </label>
      <ContentFields
        content={column.content}
        onChange={(content) => onChange({ ...column, content })}
      />
    </fieldset>
  );
}

function cleanContent(content: SlideContent): SlideContent {
  return {
    blocks: content.blocks.map((block) =>
      block.type === "paragraph"
        ? { ...block, inlines: block.inlines.filter(({ text }) => text !== "") }
        : {
            ...block,
            items: block.items.map((item) => ({
              ...item,
              inlines: item.inlines.filter(({ text }) => text !== ""),
            })),
          },
    ),
  };
}

function prepareReplacement(draft: Slide): Slide {
  const base = {
    subtitle: draft.subtitle?.trim() ? draft.subtitle : undefined,
    speakerNotes: draft.speakerNotes?.trim() ? draft.speakerNotes : undefined,
  };
  switch (draft.layout) {
    case "titleAndContent":
      return { ...draft, ...base, body: cleanContent(draft.body) };
    case "twoColumn": {
      const cleanColumn = (column: SlideColumn) => ({
        ...column,
        heading: column.heading?.trim() ? column.heading : undefined,
        content: cleanContent(column.content),
      });
      return {
        ...draft,
        ...base,
        leftColumn: cleanColumn(draft.leftColumn),
        rightColumn: cleanColumn(draft.rightColumn),
      };
    }
    default:
      return { ...draft, ...base };
  }
}

function columnBlocks({ heading, content }: SlideColumn): SlideContent["blocks"] {
  return heading?.trim()
    ? [
        { type: "paragraph", inlines: [{ type: "text", text: heading, marks: ["bold"] }] },
        ...content.blocks,
      ]
    : content.blocks;
}

function alternateLayout(slide: Slide): Slide {
  switch (slide.layout) {
    case "title":
      return { ...slide, layout: "sectionDivider" };
    case "sectionDivider":
      return { ...slide, layout: "title" };
    case "titleAndContent": {
      const { body, ...base } = slide;
      const [first] = body.blocks;
      const midpoint = Math.ceil(body.blocks.length / 2);
      let left = body.blocks.slice(0, midpoint);
      let right = body.blocks.slice(midpoint);
      if (body.blocks.length === 1 && first?.type === "unorderedList" && first.items.length > 1) {
        const split = Math.ceil(first.items.length / 2);
        left = [{ ...first, items: first.items.slice(0, split) }];
        right = [{ ...first, items: first.items.slice(split) }];
      }
      return {
        ...base,
        layout: "twoColumn",
        leftColumn: { content: { blocks: left } },
        rightColumn: { content: right.length > 0 ? { blocks: right } : blankSlideContent() },
      };
    }
    case "twoColumn": {
      const { leftColumn, rightColumn, ...base } = slide;
      return {
        ...base,
        layout: "titleAndContent",
        body: { blocks: [...columnBlocks(leftColumn), ...columnBlocks(rightColumn)] },
      };
    }
  }
}

const layoutLabels: Record<Slide["layout"], string> = {
  title: "Title",
  sectionDivider: "Section divider",
  titleAndContent: "Title and content",
  twoColumn: "Two columns",
};

const alternateLayouts: Record<Slide["layout"], Slide["layout"]> = {
  title: "sectionDivider",
  sectionDivider: "title",
  titleAndContent: "twoColumn",
  twoColumn: "titleAndContent",
};

export function SlideEditor({
  slide,
  creating = false,
  titleHint = "Enter a title",
  onSave,
  onCancel,
}: {
  slide: Slide;
  creating?: boolean;
  titleHint?: string;
  onSave: (replacement: Slide) => string | undefined;
  onCancel: () => void;
}) {
  const headingId = useId();
  const [draft, setDraft] = useState(slide);
  const [error, setError] = useState<string>();

  function update(next: Slide) {
    setDraft(next);
    setError(undefined);
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft.title.trim()) {
      setError("Enter a title for this slide.");
      return;
    }
    const candidate = SlideSchema.safeParse(prepareReplacement(draft));
    if (!candidate.success) {
      const issue = candidate.error.issues[0];
      setError(
        issue?.path.includes("inlines")
          ? "Enter text in each description or list item before saving."
          : (issue?.message ?? "Check the slide text and try again."),
      );
      return;
    }
    setError(onSave(candidate.data));
  }

  const alternative = alternateLayouts[draft.layout];

  return (
    <Card className="p-4 sm:p-5">
      <form aria-labelledby={headingId} noValidate onSubmit={submit} className="space-y-4">
        <h2 id={headingId} className="text-base font-semibold">
          {creating ? "Add a slide" : "Edit selected slide"}
        </h2>
        <label className={fieldClass}>
          <span>Slide title</span>
          <Input
            required
            autoFocus
            value={draft.title}
            placeholder={titleHint}
            hasError={Boolean(error && !draft.title.trim())}
            onChange={(event) => update({ ...draft, title: event.currentTarget.value })}
          />
        </label>
        <label className={fieldClass}>
          <span>Subtitle</span>
          <Input
            value={draft.subtitle ?? ""}
            placeholder="Enter a subtitle (optional)"
            onChange={(event) => update({ ...draft, subtitle: event.currentTarget.value })}
          />
        </label>
        <label className={fieldClass}>
          <span>Layout</span>
          <select
            className={textareaClass}
            value={draft.layout}
            onChange={() => update(alternateLayout(draft))}
          >
            <option value={draft.layout}>{layoutLabels[draft.layout]}</option>
            <option value={alternative}>{layoutLabels[alternative]}</option>
          </select>
        </label>
        {draft.layout === "titleAndContent" && (
          <ContentFields content={draft.body} onChange={(body) => update({ ...draft, body })} />
        )}
        {draft.layout === "twoColumn" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Button
              variant="secondary"
              size="sm"
              className="justify-self-start sm:col-span-2"
              onClick={() =>
                update({ ...draft, leftColumn: draft.rightColumn, rightColumn: draft.leftColumn })
              }
            >
              <ArrowLeftRight aria-hidden="true" className="size-4" />
              Swap columns
            </Button>
            <ColumnFields
              label="Left column"
              column={draft.leftColumn}
              onChange={(leftColumn) => update({ ...draft, leftColumn })}
            />
            <ColumnFields
              label="Right column"
              column={draft.rightColumn}
              onChange={(rightColumn) => update({ ...draft, rightColumn })}
            />
          </div>
        )}
        <label className={fieldClass}>
          <span>Speaker notes</span>
          <textarea
            className={textareaClass}
            rows={3}
            value={draft.speakerNotes ?? ""}
            placeholder="Enter your notes (optional)"
            onChange={(event) => update({ ...draft, speakerNotes: event.currentTarget.value })}
          />
        </label>
        {error && (
          <p role="alert" className="text-sm text-pf-error">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit">{creating ? "Add slide to deck" : "Save slide"}</Button>
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
