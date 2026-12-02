import type { Slide, SlideColumn, SlideContent, TextInlineNode } from "@paperforge/shared";
import { useId, useState, type SubmitEvent } from "react";

import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";

const fieldClass = "block space-y-1.5 text-sm font-medium";
const textareaClass =
  "block w-full rounded-lg border border-pf-border bg-pf-surface px-3 py-2 text-sm text-pf-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pf-primary";

function TextFields({
  label,
  inlines,
  onChange,
}: {
  label: string;
  inlines: TextInlineNode[];
  onChange: (inlines: TextInlineNode[]) => void;
}) {
  return inlines.map((node, index) => (
    <label key={index} className={fieldClass}>
      <span>
        {inlines.length === 1
          ? label
          : `${label} · part ${index + 1}${node.marks ? ` (${node.marks.join(", ")})` : ""}`}
      </span>
      <textarea
        className={`${textareaClass} ${node.marks?.includes("bold") ? "font-semibold" : ""} ${node.marks?.includes("italic") ? "italic" : ""}`}
        rows={2}
        value={node.text}
        onChange={(event) => {
          const text = event.currentTarget.value;
          onChange(
            inlines.map((inline, position) => (position === index ? { ...inline, text } : inline)),
          );
        }}
      />
    </label>
  ));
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

  return content.blocks.map((block, index) => (
    <div key={index} className="space-y-2.5">
      {block.type === "paragraph" ? (
        <TextFields
          label={`Paragraph ${index + 1}`}
          inlines={block.inlines}
          onChange={(inlines) => updateBlock(index, { ...block, inlines })}
        />
      ) : (
        <fieldset className="min-w-0 space-y-2.5 rounded-lg border border-pf-border px-3 pb-3">
          <legend className="px-1 text-xs font-semibold text-pf-muted">
            {block.type === "orderedList" ? "Numbered list" : "Bulleted list"}
          </legend>
          {block.items.map((item, itemIndex) => (
            <TextFields
              key={itemIndex}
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
          ))}
        </fieldset>
      )}
    </div>
  ));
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

export function SlideEditor({
  slide,
  onSave,
  onCancel,
}: {
  slide: Slide;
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
    setError(onSave(prepareReplacement(draft)));
  }

  return (
    <Card className="p-4 sm:p-5">
      <form aria-labelledby={headingId} noValidate onSubmit={submit} className="space-y-4">
        <h2 id={headingId} className="text-base font-semibold">
          Edit selected slide
        </h2>
        <label className={fieldClass}>
          <span>Slide title</span>
          <Input
            required
            autoFocus
            value={draft.title}
            hasError={Boolean(error && !draft.title.trim())}
            onChange={(event) => update({ ...draft, title: event.currentTarget.value })}
          />
        </label>
        <label className={fieldClass}>
          <span>Subtitle</span>
          <Input
            value={draft.subtitle ?? ""}
            onChange={(event) => update({ ...draft, subtitle: event.currentTarget.value })}
          />
        </label>
        {draft.layout === "titleAndContent" && (
          <ContentFields content={draft.body} onChange={(body) => update({ ...draft, body })} />
        )}
        {draft.layout === "twoColumn" && (
          <div className="grid gap-3 sm:grid-cols-2">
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
            onChange={(event) => update({ ...draft, speakerNotes: event.currentTarget.value })}
          />
        </label>
        {error && (
          <p role="alert" className="text-sm text-pf-error">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit">Save slide</Button>
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
