import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { MAX_DECK_SLIDES, type SlideOutline, type SlideOutlineSlide } from "@paperforge/shared";
import { Button, IconButton, TextField, TextArea, Select } from "../../components/studio";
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
  change,
  selected,
  select,
}: {
  outline: SlideOutline;
  change: (next: SlideOutline) => void;
  selected: string;
  select: (id: string) => void;
}) {
  const rows = positions(outline.sections);
  const full = rows.length >= MAX_DECK_SLIDES;
  function update(recipe: (sections: SlideOutline["sections"]) => void) {
    const next = structuredClone(outline);
    recipe(next.sections);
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
                    <div className="col-start-2 flex flex-wrap items-center justify-between gap-1">
                      <Select
                        aria-label={"Layout " + n}
                        className="text-[13px]"
                        value={row.layout ?? "titleAndContent"}
                        onChange={(e) =>
                          patch({ layout: e.target.value as SlideOutlineSlide["layout"] })
                        }
                      >
                        {layoutKeys.map((k) => (
                          <option key={k} value={k}>
                            {layouts[k]}
                          </option>
                        ))}
                      </Select>
                      <div className="flex">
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
