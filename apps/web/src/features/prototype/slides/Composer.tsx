import { useEntryState } from "../ui/entry";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { addDoc } from "../store";
import { availableSlides, draftOutline } from "../data";
import { count as describeCount } from "../documents";
import type { Slide, SlideDeck } from "../types";
import {
  Button,
  GenerationProgress,
  Composer,
  SourceField,
  Details,
  Metadata,
  useSourceDetails,
  Select,
  Stepper,
} from "../ui";
import { openingActivity, blankSlide, sourceFigure, styles, type Style } from "./deck";
import { Outline } from "./Outline";
import { ThemePicker, SlideView } from "./SlideView";

const stages = [
  "Reading selected sources",
  "Matching sections to the outline",
  "Setting slide layouts",
  "Adding speaker notes and citations",
];
const audiences = [
  "First-year undergraduates",
  "Second-year undergraduates",
  "Final-year undergraduates",
  "Postgraduates",
  "General audience",
];
const preview: Slide = {
  id: "preview",
  title: "Your lecture title",
  subtitle: "Choose a source to see its opening slide.",
  layout: "title",
  notes: "",
};

export function SlidesComposer() {
  const navigate = useNavigate();
  const details = useSourceDetails("slides");
  const { selected: chosen, setIds, title, courseCode } = details;
  const [requestedCount, setCount] = useEntryState("requestedCount", 8);
  const [audience, setAudience] = useEntryState("audience", audiences[0]!);
  const [style, setStyle] = useEntryState<Style>("style", "Lecture");
  const [themeId, setTheme] = useEntryState("themeId", "chalk");
  const [outline, setOutline] = useEntryState<Slide[] | undefined>("outline", undefined);
  const [selected, select] = useEntryState("selected", "");
  const [generating, setGenerating] = useState(false);
  const [editing, setEditing] = useEntryState("editing", false);
  const available = useMemo(() => Math.min(20, availableSlides(chosen)), [chosen]);
  const count = chosen.length ? Math.min(requestedCount, available) : requestedCount;
  const rows = useMemo(
    () => (chosen.length ? draftOutline(chosen, count, style) : []),
    [chosen, count, style],
  );
  const active = editing ? outline : undefined;
  const first = outline?.[0] ?? rows[0] ?? preview;
  const slide =
    active?.find((s) => s.id === selected) ??
    (outline ? first : { ...first, title: title || first.title });
  function generate() {
    if (!outline) return;
    const now = new Date().toISOString();
    const doc: SlideDeck = {
      kind: "slides",
      id: crypto.randomUUID(),
      title: title.trim(),
      courseCode: courseCode.trim(),
      audience,
      themeId,
      slides: openingActivity(outline, audience, chosen),
      sourceIds: chosen.map((s) => s.id),
      status: "draft",
      createdAt: now,
      updatedAt: now,
    };
    addDoc(doc);
    navigate("/prototype/slides/" + doc.id, { replace: true });
  }
  function revise() {
    setOutline(undefined);
  }
  function step(next: boolean) {
    setEditing(next);
    select("");
    document.documentElement.scrollTop = 0;
  }
  const draft = (
    <Button
      variant="primary"
      disabled={!rows.length || !title.trim()}
      onClick={() => {
        setOutline(outline ?? rows.map((row, i) => (i ? row : { ...row, title })));
        step(true);
      }}
    >
      {outline
        ? "Review outline"
        : "Draft " + describeCount(chosen.length ? rows.length : count, "slide")}
    </Button>
  );
  const create = (
    <Button
      variant="primary"
      disabled={outline?.some((s) => !s.title.trim())}
      onClick={() => setGenerating(true)}
    >
      Create slides
    </Button>
  );
  return (
    <>
      <Composer
        title={active ? "Edit outline" : "New slide deck"}
        previousStep={!!active}
        backLabel={active ? "deck settings" : "slides"}
        back={() => (active ? step(false) : navigate("/prototype/slides"))}
        preview={
          <div className="px-1 pb-1">
            <div className="mb-3 flex justify-between text-[13px]">
              <h2 className="font-semibold">
                {active ? "Slide " + (active.indexOf(slide) + 1) : "Opening slide"}
              </h2>
              <Metadata
                className="text-ed-ink-3"
                items={[
                  describeCount(chosen.length, "source"),
                  describeCount(outline?.length ?? count, "slide"),
                ]}
              />
            </div>
            <div className="overflow-hidden rounded-ed-paper shadow-ed-paper">
              <SlideView
                slide={slide}
                deck={{ courseCode, themeId }}
                number={active ? active.indexOf(slide) + 1 : 1}
              />
            </div>
            <h2 className="mt-6 mb-3 font-semibold">Theme</h2>
            <ThemePicker
              slide={slide}
              deck={{ courseCode, themeId }}
              number={active ? active.indexOf(slide) + 1 : 1}
              onChange={setTheme}
            />
          </div>
        }
        action={active ? create : draft}
        problem={
          active
            ? active.some((s) => !s.title.trim()) && "Give each slide a title."
            : !chosen.length
              ? "Choose at least one source."
              : !title.trim()
                ? "Enter a title."
                : !rows.length
                  ? "Choose a source with material for slides."
                  : ""
        }
      >
        {active ? (
          <>
            <h2 className="mb-2 text-xl font-semibold">
              {active.length} {active.length === 1 ? "slide" : "slides"}
            </h2>
            <Outline
              rows={active}
              sources={chosen}
              change={setOutline}
              selected={slide.id}
              select={select}
              add={() => {
                const extra =
                  draftOutline(chosen, available, style).find(
                    (candidate) => !active.some((row) => row.origin === candidate.origin),
                  ) ?? blankSlide("bullets", sourceFigure(chosen[0]));
                setOutline([...active, extra]);
                select(extra.id);
              }}
            />
          </>
        ) : (
          <>
            <SourceField
              selected={chosen}
              onChange={(next) => {
                setIds(next);
                revise();
              }}
            />
            <Details
              kind="Slide deck"
              details={{
                ...details,
                setTitle: (value) => {
                  details.setTitle(value);
                  if (outline)
                    setOutline(
                      outline.map((row) =>
                        row.layout === "title" && row.title === title
                          ? { ...row, title: value }
                          : row,
                      ),
                    );
                },
              }}
            >
              <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-ed-line pt-5">
                <span className="font-medium">Slide count</span>
                <Stepper
                  label="Slide count"
                  value={Math.max(1, count)}
                  min={1}
                  max={chosen.length ? Math.max(1, available) : 20}
                  disabled={chosen.length > 0 && available === 0}
                  onChange={(v) => {
                    if (count !== v) {
                      setCount(v);
                      revise();
                    }
                  }}
                />
              </div>
              <div className="mt-5 grid items-start gap-4 sm:grid-cols-[1.6fr_1fr]">
                <Select
                  label="Audience"
                  hint="Sets the opening activity in speaker notes."
                  value={audience}
                  onChange={(e) => setAudience(e.target.value)}
                >
                  {audiences.map((a) => (
                    <option key={a}>{a}</option>
                  ))}
                </Select>
                <Select
                  label="Style"
                  value={style}
                  onChange={(e) => {
                    setStyle(e.target.value as Style);
                    revise();
                  }}
                >
                  {styles.map((a) => (
                    <option key={a}>{a}</option>
                  ))}
                </Select>
              </div>
              {outline && (
                <p className="mt-3 text-[13px] text-ed-ink-3">
                  Changing sources, slide count or style will replace your outline.
                </p>
              )}
            </Details>
          </>
        )}
      </Composer>{" "}
      {generating && (
        <GenerationProgress
          title="Creating slides"
          steps={stages}
          onCancel={() => setGenerating(false)}
          onComplete={generate}
        />
      )}
    </>
  );
}
