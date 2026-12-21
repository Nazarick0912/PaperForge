import {
  SlideDeckSchema,
  SlideOutlineSchema,
  type SlideDeck,
  type SlideContent,
} from "@paperforge/shared";
import { useState, type SubmitEvent } from "react";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";

function plainText(content: SlideContent) {
  return content.blocks
    .flatMap((block) =>
      (block.type === "paragraph" ? [block] : block.items).map((item) =>
        item.inlines.map((node) => node.text).join(""),
      ),
    )
    .join(" · ");
}

function currentOutline(deck: SlideDeck) {
  return SlideOutlineSchema.parse({
    id: deck.outlineId ?? deck.id,
    title: deck.title,
    sourceReferences: deck.sourceReferences,
    sections: deck.sections.map((section) => ({
      id: section.outlineSectionId ?? section.id,
      title: section.title,
      sourceReferences: section.sourceReferences,
      slides: section.slides.map((slide) => ({
        id: slide.outlineSlideId ?? slide.id,
        title: slide.title,
        layout: slide.layout,
        sourceReferences: slide.sourceReferences,
        summary:
          slide.layout === "titleAndContent"
            ? plainText(slide.body)
            : slide.layout === "twoColumn"
              ? [plainText(slide.leftColumn.content), plainText(slide.rightColumn.content)].join(
                  " · ",
                )
              : slide.subtitle,
      })),
    })),
  });
}

// Derive the plan from the current snapshot so a review never rolls back
// previous edits, layout choices or selective regeneration.
export function ReviewOutline({
  deck,
  onApply,
  onClose,
}: {
  deck: SlideDeck;
  onApply: (deck: SlideDeck) => void;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const outline = currentOutline(deck);
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const title = (id: string) => String(data.get(id) ?? "").trim();
    const updated = SlideDeckSchema.safeParse({
      ...deck,
      title: title(outline.id),
      sections: deck.sections.map((section) => ({
        ...section,
        title: title(section.outlineSectionId ?? section.id),
        slides: section.slides.map((slide) => ({
          ...slide,
          title: title(slide.outlineSlideId ?? slide.id),
        })),
      })),
    });
    if (!updated.success) {
      setError("Give the deck, sections and slides nonempty titles.");
      return;
    }
    onApply(updated.data);
  }
  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border border-pf-border p-4 text-sm">
      {editing ? (
        <Input name={outline.id} aria-label="Deck title" defaultValue={outline.title} />
      ) : (
        <h3 className="text-base font-semibold">{outline.title}</h3>
      )}
      <div className="max-h-96 space-y-4 overflow-y-auto pr-2">
        {outline.sections.map((section, i) => (
          <section key={section.id} className="space-y-2">
            {editing ? (
              <Input
                name={section.id}
                aria-label={"Section " + (i + 1) + " title"}
                defaultValue={section.title}
              />
            ) : (
              <h4 className="font-semibold text-pf-primary-hover">{section.title}</h4>
            )}
            {section.slides.map((slide, j) => (
              <div key={slide.id} className="space-y-1 border-l-2 border-pf-border pl-3">
                {editing ? (
                  <Input
                    name={slide.id}
                    aria-label={"Section " + (i + 1) + " slide " + (j + 1) + " title"}
                    defaultValue={slide.title}
                  />
                ) : (
                  <p className="font-medium">{slide.title}</p>
                )}
                <p className="wrap-anywhere text-pf-muted">{slide.summary}</p>
              </div>
            ))}
          </section>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-pf-error">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        {editing ? (
          <Button size="sm" type="submit">
            Apply titles
          </Button>
        ) : (
          <Button key="edit" size="sm" onClick={() => setEditing(true)}>
            Edit titles
          </Button>
        )}
        <Button size="sm" variant="secondary" onClick={onClose}>
          {editing ? "Cancel" : "Close outline"}
        </Button>
      </div>
    </form>
  );
}
