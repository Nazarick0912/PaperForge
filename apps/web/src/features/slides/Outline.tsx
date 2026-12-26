import { useState } from "react";
import { unique } from "./writeDeck";
import { figureReferences } from "./visualHelpers";
import { Figures } from "./FigurePicker";
import { SourceFigure } from "../../components/studio/SourceFigure";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import {
  layoutHoldsVisual,
  MAX_DECK_SLIDES,
  type SlideLayoutKind,
  type SlideOutline,
  type SlideOutlineSlide,
  type SlideVisualSuggestion,
  type SourceReference,
} from "@paperforge/shared";
import { Dialog, Button, IconButton, TextField, TextArea, Select } from "../../components/studio";
import { layoutKeys, layouts, moveSlide, positions } from "./deck";

function newRow(): SlideOutlineSlide {
  return {
    id: crypto.randomUUID(),
    layout: "titleAndContent",
    title: "New slide",
    sourceReferences: [],
  };
}
export function Outline({
  outline,
  scope,
  change,
  selected,
  select,
}: {
  outline: SlideOutline;
  scope?: SourceReference[];
  change: (next: SlideOutline) => void;
  selected: string;
  select: (id: string) => void;
}) {
  const rows = positions(outline.sections);
  const full = rows.length >= MAX_DECK_SLIDES;
  function update(recipe: (sections: SlideOutline["sections"]) => void) {
    const next = structuredClone(outline);
    recipe(next.sections);
    for (const section of next.sections)
      section.sourceReferences = unique(section.slides.flatMap((s) => s.sourceReferences));
    next.sourceReferences = unique(next.sections.flatMap((s) => s.sourceReferences));
    change(next);
  }
  return (
    <div className="space-y-5">
      {outline.sections.map((section, s) => {
        function moveSection(to: number) {
          update((sections) => {
            sections.splice(to, 0, ...sections.splice(s, 1));
          });
        }
        return (
          <section key={section.id}>
            <div className="flex items-center gap-1">
              <div className="min-w-0 flex-1">
                <TextField
                  aria-label={"Section " + (s + 1) + " title"}
                  className="font-semibold"
                  value={section.title}
                  onChange={(e) =>
                    update((sections) => {
                      sections[s]!.title = e.target.value;
                    })
                  }
                />
              </div>
              <IconButton
                compact
                label={"Move section " + (s + 1) + " up"}
                disabled={!s}
                onClick={() => moveSection(s - 1)}
              >
                <ArrowUp />
              </IconButton>
              <IconButton
                compact
                label={"Move section " + (s + 1) + " down"}
                disabled={s === outline.sections.length - 1}
                onClick={() => moveSection(s + 1)}
              >
                <ArrowDown />
              </IconButton>
            </div>
            <ol className="divide-y divide-ed-line">
              {section.slides.map((row, i) => {
                const index = rows.findIndex((entry) => entry.slide === row),
                  n = index + 1;
                function patch(values: Partial<SlideOutlineSlide>) {
                  const current = row.visualSuggestion;
                  const visual = values.visualSuggestion;
                  if (
                    "visualSuggestion" in values &&
                    (current?.kind === "figure" || visual?.kind === "figure")
                  ) {
                    const { sourceReferences, figure } = figureReferences(
                      row.sourceReferences,
                      current?.kind === "figure" ? current : undefined,
                      visual?.kind === "figure" ? visual : undefined,
                    );
                    if (figure?.citationAdded) values.passageSlices = undefined;
                    values.sourceReferences = sourceReferences;
                    values.visualSuggestion = figure ?? visual;
                  }
                  update((sections) => Object.assign(sections[s]!.slides[i]!, values));
                }
                function move(to: number) {
                  update((sections) => moveSlide(sections, index, to));
                  select(row.id);
                }
                return (
                  <li
                    key={row.id}
                    className="grid grid-cols-[1.4rem_minmax(0,1fr)] items-start gap-x-2 gap-y-2 py-3"
                    onFocus={() => select(row.id)}
                  >
                    <span
                      className={
                        "mt-2 text-center text-[13px] " +
                        (row.id === selected ? "font-semibold text-ed-accent" : "text-ed-ink-3")
                      }
                    >
                      {n}
                    </span>
                    <TextField
                      aria-label={"Title " + n}
                      value={row.title}
                      placeholder="Slide title"
                      className="font-medium text-ellipsis"
                      onChange={(e) => patch({ title: e.target.value })}
                    />
                    <div className="col-start-2">
                      <TextArea
                        aria-label={"Summary " + n}
                        placeholder="Summary"
                        rows={2}
                        value={row.summary ?? ""}
                        onChange={(e) => patch({ summary: e.target.value || undefined })}
                      />
                    </div>
                    <div className="col-start-2 flex flex-wrap items-center gap-2">
                      <Select
                        aria-label={"Layout " + n}
                        className="text-[13px]"
                        value={row.layout ?? "titleAndContent"}
                        onChange={(e) => {
                          const layout = e.target.value as SlideLayoutKind;
                          patch({
                            layout,
                            ...(!layoutHoldsVisual(layout) && { visualSuggestion: undefined }),
                          });
                        }}
                      >
                        {layoutKeys.map((k) => (
                          <option key={k} value={k}>
                            {layouts[k]}
                          </option>
                        ))}
                      </Select>
                      {layoutHoldsVisual(row.layout ?? "titleAndContent") && (
                        <Suggestion
                          row={row}
                          n={n}
                          scope={scope ?? row.sourceReferences}
                          patch={patch}
                        />
                      )}
                      <div className="ml-auto flex">
                        <IconButton
                          compact
                          label={"Move slide " + n + " up"}
                          disabled={!index}
                          onClick={() => move(index - 1)}
                        >
                          <ArrowUp />
                        </IconButton>
                        <IconButton
                          compact
                          label={"Move slide " + n + " down"}
                          disabled={n === rows.length}
                          onClick={() => move(index + 1)}
                        >
                          <ArrowDown />
                        </IconButton>
                        <IconButton
                          compact
                          label={"Remove slide " + n}
                          disabled={rows.length === 1}
                          onClick={() =>
                            update((sections) => {
                              if (section.slides.length === 1) sections.splice(s, 1);
                              else sections[s]!.slides.splice(i, 1);
                            })
                          }
                        >
                          <Trash2 />
                        </IconButton>
                      </div>
                    </div>
                    {row.visualSuggestion && (
                      <div className="col-start-2">
                        {row.visualSuggestion.kind === "figure" ? (
                          <div className="flex items-center gap-3 text-sm text-ed-ink-2">
                            <div className="h-14 w-24 shrink-0 overflow-hidden rounded-ed-control border border-ed-line">
                              <SourceFigure figure={row.visualSuggestion} />
                            </div>
                            <span className="wrap-anywhere">{row.visualSuggestion.altText}</span>
                          </div>
                        ) : (
                          <TextField
                            aria-label={"Visual description " + n}
                            maxLength={160}
                            placeholder="What should the visual show?"
                            value={row.visualSuggestion.description}
                            onChange={(e) => {
                              const v = row.visualSuggestion;
                              if (v && v.kind !== "figure")
                                patch({ visualSuggestion: { ...v, description: e.target.value } });
                            }}
                          />
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
            <Button
              variant="ghost"
              disabled={full}
              onClick={() => {
                const row = newRow();
                update((sections) => sections[s]!.slides.push(row));
                select(row.id);
              }}
            >
              <Plus />
              Add slide
            </Button>
          </section>
        );
      })}
      <Button
        disabled={full}
        onClick={() => {
          const row = newRow();
          update((sections) =>
            sections.push({
              id: crypto.randomUUID(),
              title: "New section",
              slides: [row],
              sourceReferences: [],
            }),
          );
          select(row.id);
        }}
      >
        <Plus />
        Add section
      </Button>
    </div>
  );
}

function Suggestion({
  row,
  n,
  scope,
  patch,
}: {
  row: SlideOutlineSlide;
  n: number;
  scope: SourceReference[];
  patch: (values: Partial<SlideOutlineSlide>) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const current = row.visualSuggestion;
  return (
    <>
      <Select
        aria-label={"Visual " + n}
        className="text-[13px]"
        value={current?.kind ?? ""}
        onChange={(e) => {
          const kind = e.target.value as SlideVisualSuggestion["kind"] | "";
          if (kind === "figure") return setChoosing(true);
          patch({
            visualSuggestion: kind
              ? {
                  kind,
                  description: (row.summary || row.title).replace(/\s+/gu, " ").slice(0, 160),
                }
              : undefined,
          });
        }}
      >
        <option value="">No visual</option>
        <option value="figure">Figure</option>
        <option value="chart">Chart</option>
        <option value="table">Table</option>
        <option value="diagram">Diagram</option>
        <option value="code">Code</option>
        <option value="maths">Maths</option>
      </Select>
      {current?.kind === "figure" && (
        <Button compact variant="ghost" onClick={() => setChoosing(true)}>
          Change figure
        </Button>
      )}
      {choosing && (
        <Dialog open title="Choose a figure" onClose={() => setChoosing(false)}>
          <Figures
            scope={scope}
            value={current?.kind === "figure" ? current : undefined}
            onChange={(figure) => {
              patch({ visualSuggestion: figure });
              setChoosing(false);
            }}
          />
        </Dialog>
      )}
    </>
  );
}
