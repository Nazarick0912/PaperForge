import { GenerationPreview } from "../../components/studio/GenerationPreview";
import { useEffect, useMemo, useState } from "react";
import { CourseField, ScopeConfirmation } from "../../components/studio/Composer";
import { readinessReason } from "../../components/studio/sourceStatus";
import { useLocation, useNavigate } from "react-router";
import {
  MAX_DECK_SLIDES,
  MAX_SLIDES_PER_REQUEST,
  SlideDeckSchema,
  SlideOutlineSchema,
  SlideThemeIdSchema,
  type SlideDeck,
  type SlideOutline,
  type SlideGenerationConfig,
  type SlideThemeId,
  slideVisual,
} from "@paperforge/shared";
import {
  Button,
  Checkbox,
  Composer,
  Details,
  GenerationProgress,
  Metadata,
  Select,
  SourceField,
  TextArea,
  TextField,
  useEntryState,
  useSourceDetails,
  useGenerationTask,
} from "../../components/studio";
import { count } from "../../components/studio/documents";
import {
  getSlideGenerationOptions,
  type SlideAiMode,
  requestSlideOutline,
  requestGeneratedDeck,
  saveSlideDeck,
} from "../../lib/api/slides";
import { newDeck, sourceTitle, rememberDoc, toCanonical, useLibrary } from "../../lib/workspace";
import { outlinePreview, positions } from "./deck";
import { restoreParts, writeDeck } from "./writeDeck";
import { Outline } from "./Outline";
import { DeckLengthField } from "./DeckLengthField";
import { ThemePicker } from "./Tools";
import { SlidePreview } from "../../components/studio/SlidePreview";

const audiences = [
  "First-year undergraduates",
  "Second-year undergraduates",
  "Third-year undergraduates",
  "Fourth-year undergraduates",
  "Postgraduates",
  "General audience",
];
// Browser history entries saved before this list may still hold the old name for the fourth year.
const fourthYear = (remembered: string) =>
  remembered.replace(
    /^Final-year undergraduates$|(?<="intendedAudience":")Final-year undergraduates(?=")/,
    "Fourth-year undergraduates",
  );

// Keep the editor's temporarily empty titles on history traversal. Validate all
// other fields against the same schema as the generation response.
function restoreOutline(raw: string) {
  if (!raw) return;
  try {
    const plan: SlideOutline = JSON.parse(raw);
    const normalized = structuredClone(plan);
    for (const section of normalized.sections) {
      for (const row of section.slides) {
        const suggestion = row.visualSuggestion;
        if (suggestion && suggestion.kind !== "figure" && !suggestion.description.trim())
          suggestion.description = "Untitled";
        if (!row.title.trim()) row.title = "Untitled";
        if (!row.summary?.trim()) delete row.summary;
      }
      if (!section.title.trim()) section.title = "Untitled";
    }
    if (
      SlideOutlineSchema.safeParse(normalized).success &&
      positions(plan.sections).length <= MAX_DECK_SLIDES
    )
      return plan;
  } catch {
    return;
  }
}
function restoreDeck(raw: string) {
  if (!raw) return;
  try {
    return SlideDeckSchema.safeParse(JSON.parse(raw)).data;
  } catch {
    return;
  }
}

export function SlidesComposer() {
  const navigate = useNavigate();
  const { state } = useLocation();
  const library = useLibrary("sources");
  const [provider, setProvider] = useState<SlideAiMode | null>();
  const [consent, setConsent] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void getSlideGenerationOptions(controller.signal).then(
      (mode) => {
        if (!controller.signal.aborted) setProvider(mode);
      },
      () => {
        if (!controller.signal.aborted) setProvider(null);
      },
    );
    return () => controller.abort();
  }, []);
  const gemini = provider === "funded" || provider === "free-tier" ? provider : undefined;
  const funded = provider === "funded";
  const maxSlides = funded ? MAX_SLIDES_PER_REQUEST : MAX_DECK_SLIDES;
  const [requested, setCount] = useEntryState("requestedCount", 8);
  const [savedAudience, setAudience] = useEntryState("audience", audiences[0]!);
  const audience = fourthYear(savedAudience);
  const [topic, setTopic] = useEntryState("topic", "");
  const [objectives, setObjectives] = useEntryState("objectives", "");
  const [themeId, setTheme] = useEntryState<SlideThemeId>("themeId", "academic-clean");
  const theme = SlideThemeIdSchema.safeParse(themeId).data ?? "academic-clean";
  const [raw, setRaw] = useEntryState("slideOutline", "");
  const outline = useMemo(() => restoreOutline(fourthYear(raw)), [raw]);
  const [settings, setSettings] = useEntryState("outlineSettings", "");
  // Drafts from before this setting keep the number they were made with.
  const [automatic, setAutomatic] = useEntryState(
    "automaticLength",
    requested === 8 && !settings.includes('"targetSlideCount":'),
  );
  const [atMost, setAtMost] = useEntryState("atMostLength", false);
  const length = automatic ? "automatic" : atMost ? "atMost" : "exact";
  const lengthLabel = (length === "atMost" ? "up to " : "") + count(requested, "slide");
  const [editing, setEditing] = useEntryState("editing", false);
  const [current, select] = useEntryState("selected", "");
  const [written, setWritten] = useEntryState("writtenSlides", "");
  const [writingFrom, setWritingFrom] = useState(1);
  const [pending, setPending] = useEntryState("unsavedDeck", "");
  const deck = useMemo(() => restoreDeck(pending), [pending]);
  const [step, setStep, trigger] = useGenerationTask<"outline" | "deck" | "save">();
  const active = editing && !deck ? outline : undefined;
  const details = useSourceDetails("slides", !active && !deck && !step);
  const { selected, title, courseCode } = details;
  const goals = objectives
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const config: SlideGenerationConfig = {
    title: title.trim(),
    sourceReferences: details.scope.references,
    targetSlideCount: length === "exact" ? requested : undefined,
    maxSlideCount: length === "atMost" ? requested : undefined,
    intendedAudience: audience,
    topicFocus: topic.trim() || undefined,
    learningObjectives: goals.length ? goals : undefined,
    preferredTheme: theme,
  };
  const signature = JSON.stringify({
    ...config,
    gemini,
    title: undefined,
    preferredTheme: undefined,
  });
  const reuse = !!outline && fourthYear(settings) === signature;
  const sourcesLoaded =
    library.status === "ready" && details.scope.documents.length === selected.length;
  if (editing && !deck && outline && sourcesLoaded && !reuse) {
    setEditing(false);
    if (step === "deck") setStep(undefined);
  }
  const rows = active ? positions(active.sections) : [];
  const cited = new Set(
    rows.flatMap(({ slide }) => slide.sourceReferences.map((ref) => ref.documentId.toLowerCase())),
  );
  const index = Math.max(
    0,
    rows.findIndex((r) => r.slide.id === current),
  );
  const shown = deck
    ? positions(deck.sections).length
    : rows.length || (length === "exact" ? requested : 0);
  const slide =
    deck?.sections[0]?.slides[0] ??
    outlinePreview(
      rows[index]?.slide ?? {
        id: "preview",
        layout: "title",
        title: title || "Your lecture title",
        summary: audience,
        sourceReferences: [],
      },
    );
  function editOutline(edit: boolean) {
    setEditing(edit);
    document.documentElement.scrollTop = 0;
  }
  function save(next: SlideDeck) {
    details.setCourse(courseCode.trim());
    setPending(JSON.stringify(next));
    setStep("save");
  }
  const problem =
    library.status === "error"
      ? library.error
      : !selected.length
        ? "Choose at least one source."
        : details.scope.problem
          ? details.scope.problem
          : !title.trim()
            ? "Enter a title."
            : !active && !automatic && requested > maxSlides
              ? funded
                ? `Funded generation supports up to ${maxSlides} slides. Lower the slide count or switch to Automatic.`
                : `A deck can have up to ${maxSlides} slides. Lower the slide count or switch to Automatic.`
              : active && !SlideOutlineSchema.safeParse(active).success
                ? "Check the section and slide titles, summaries and visual descriptions."
                : "";
  const close = () => setStep(undefined);
  return (
    <>
      <Composer
        title={active ? "Edit outline" : "New slide deck"}
        previousStep={!!active}
        backLabel={active ? "deck settings" : "slides"}
        back={() => (active ? editOutline(false) : navigate("/slides"))}
        preview={
          <div className="px-1 pb-1">
            <div className="mb-3 flex justify-between text-[13px]">
              <h2 className="font-semibold">{active ? "Slide " + (index + 1) : "Opening slide"}</h2>
              <Metadata
                className="text-ed-ink-3"
                items={[count(selected.length, "source"), shown > 0 && count(shown, "slide")]}
              />
            </div>
            <SlidePreview
              thumbnail
              slide={slide}
              theme={deck?.theme ?? theme}
              number={index + 1}
              footer={courseCode.trim()}
            />
            {!deck && (
              <>
                <h2 className="mt-6 mb-3 font-semibold">Theme</h2>
                <ThemePicker slide={slide} theme={theme} onChange={setTheme} />
              </>
            )}
          </div>
        }
        action={
          deck ? (
            <>
              <Button
                ref={trigger}
                variant="primary"
                disabled={!!step}
                onClick={() => setStep("save")}
              >
                Retry save
              </Button>
              <Button disabled={!!step} onClick={() => setPending("")}>
                Discard unsaved deck
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="primary"
                disabled={
                  !!step || !!problem || (!!active && !sourcesLoaded) || (!!gemini && !consent)
                }
                onClick={() =>
                  active ? setStep("deck") : reuse ? editOutline(true) : setStep("outline")
                }
              >
                {active
                  ? "Create slides"
                  : reuse
                    ? "Review outline"
                    : automatic
                      ? "Draft outline"
                      : "Draft " + lengthLabel}
              </Button>
              {!active && (
                <Button
                  disabled={!!step}
                  onClick={() => {
                    const blank = toCanonical({
                      ...newDeck(title.trim() || "Untitled deck", courseCode),
                      theme,
                    });
                    if (blank.ok) save(blank.value);
                  }}
                >
                  Start with a blank deck
                </Button>
              )}
            </>
          )
        }
        problem={deck ? "Your deck is ready to save." : problem}
      >
        {gemini && !deck && (
          <Checkbox
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
            label={
              "Send selected extracted text to Gemini for the outline and slides" +
              (gemini === "funded" ? " (uses the configured budget)." : " (free tier).")
            }
          />
        )}
        {library.status === "error" && (
          <Button onClick={() => void library.reload()}>Reload sources</Button>
        )}
        {deck ? (
          <>
            <h2 className="text-xl font-semibold">{deck.title}</h2>
            <CourseField details={details} disabled={!!step} />
          </>
        ) : active ? (
          <>
            <h2 className="mb-2 text-xl font-semibold">{count(rows.length, "slide")}</h2>
            {rows.length >= MAX_DECK_SLIDES && (
              <p className="text-sm text-ed-ink-2">
                This is the most a deck can have. Remove a slide to add another.
              </p>
            )}
            {!!active.neededSlideCount && active.neededSlideCount > MAX_DECK_SLIDES && (
              <p role="note" className="text-sm text-ed-warn">
                Your sources could fill about {active.neededSlideCount} slides, but a deck can have
                up to {MAX_DECK_SLIDES}. Some topics are shortened here. Consider splitting the
                sources into more than one deck.
              </p>
            )}
            {selected
              .filter((source) => !cited.has(source.id.toLowerCase()))
              .map((source) => (
                <p key={source.id} role="note" className="text-sm text-ed-warn wrap-anywhere">
                  No slide cites {sourceTitle(source)}.
                </p>
              ))}
            {details.scope.documents.map(
              (doc) =>
                doc.gaps.length > 0 && (
                  <p key={doc.documentId} className="text-sm text-ed-warn">
                    {sourceTitle(selected.find((s) => s.id === doc.documentId)!)} ·{" "}
                    {doc.gaps.map((reason) => readinessReason(reason)).join(" ")}
                  </p>
                ),
            )}
            <ScopeConfirmation scope={details.scope} />
            <Outline
              outline={active}
              scope={config.sourceReferences}
              change={(next) => setRaw(JSON.stringify(next))}
              selected={slide.id}
              select={select}
            />
          </>
        ) : (
          <>
            <SourceField details={details} />
            <Details kind="Slide deck" details={details} disabled={!!step}>
              <DeckLengthField
                mode={length}
                onModeChange={(next) => {
                  setAutomatic(next === "automatic");
                  setAtMost(next === "atMost");
                }}
                slideCount={requested}
                onSlideCountChange={setCount}
                max={maxSlides}
                limitNote={
                  funded
                    ? `Funded generation supports up to ${MAX_SLIDES_PER_REQUEST} slides.`
                    : undefined
                }
                automaticNote={
                  funded
                    ? `Matches your material, up to ${MAX_SLIDES_PER_REQUEST} slides for funded generation; you can adjust the outline afterwards.`
                    : undefined
                }
                disabled={!!step}
              />
              <Select
                label="Audience"
                value={audience}
                onChange={(e) => setAudience(e.target.value)}
              >
                {audiences.map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </Select>
              <TextField
                label="Topic focus"
                placeholder="Optional"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
              />
              <TextArea
                label="Learning objectives"
                placeholder="One objective per line"
                value={objectives}
                onChange={(e) => setObjectives(e.target.value)}
              />
              {outline && !reuse && (
                <p className="text-sm text-ed-warn">
                  Source selection or settings changed. Draft a new outline.
                </p>
              )}
            </Details>
          </>
        )}
      </Composer>
      {step === "outline" && (
        <GenerationProgress
          returnFocus={trigger}
          title="Drafting outline"
          sources={selected.map(sourceTitle)}
          steps={[
            {
              id: "outline",
              label: "Planning " + (automatic ? "the slides" : lengthLabel),
              state: "active",
            },
          ]}
          run={async (signal) => ({
            outline: await requestSlideOutline(config, signal, gemini),
            signature,
          })}
          onCancel={close}
          onComplete={({ outline, signature }) => {
            setRaw(JSON.stringify(outline));
            setSettings(signature);
            setWritten("");
            select("");
            editOutline(true);
            close();
          }}
        />
      )}
      {((step === "deck" && outline && (reuse || deck)) || (step === "save" && deck)) && (
        <GenerationProgress
          returnFocus={trigger}
          title={step === "deck" ? "Creating slides" : "Saving slides"}
          delay={step === "save"}
          sources={step === "deck" ? selected.map(sourceTitle) : undefined}
          steps={
            step === "deck"
              ? [
                  { id: "outline", label: "Outline approved", state: "done" },
                  {
                    id: "deck",
                    label: "Writing " + count(positions(outline!.sections).length, "slide"),
                    state: "active",
                  },
                  { id: "save", label: "Save to Slides", state: "next" },
                ]
              : undefined
          }
          preview={
            step === "deck" &&
            outline && (
              <GenerationPreview
                slides
                title={config.title}
                rows={positions(outline.sections)
                  .slice(writingFrom - 1)
                  .map((row) => row.slide.title)}
              />
            )
          }
          run={async (signal, { working, saving }) => {
            let generated = deck;
            if (!generated) {
              const plan = { ...outline!, title: config.title };
              const finished = restoreParts(written);
              generated = await writeDeck({
                outline: plan,
                serial: !!gemini,
                theme,
                finished,
                write: (part) =>
                  requestGeneratedDeck(
                    part.outline,
                    part.otherSlides,
                    theme,
                    config.sourceReferences,
                    signal,
                    gemini,
                  ),
                onWriting(from, label) {
                  setWritingFrom(from);
                  working(label);
                },
                onFinished: () => setWritten(JSON.stringify([...finished])),
                signal,
              });
              details.setCourse(courseCode.trim());
              setWritten("");
              setPending(JSON.stringify(generated));
            }
            if (step === "deck") saving("Saving to Slides");
            const course = courseCode.trim();
            const meta = { courseCode: course, status: "draft" as const };
            const withFooter = { ...generated, footer: course || undefined };
            const result = await saveSlideDeck(withFooter, signal, meta);
            if (result.value.id !== generated.id)
              throw new Error("The saved deck could not be confirmed.");
            return { saved: result.value, meta: { ...meta, updatedAt: result.revision } };
          }}
          onCancel={close}
          onComplete={({ saved, meta }) => {
            rememberDoc(saved, meta);
            setPending("");
            const requested = new Set(
              outline?.sections.flatMap((s) =>
                s.slides.filter((r) => r.visualSuggestion).map((r) => r.id),
              ),
            );
            const missing = saved.sections
              .flatMap((s) => s.slides)
              .flatMap((slide, i) =>
                slide.outlineSlideId && requested.has(slide.outlineSlideId) && !slideVisual(slide)
                  ? [i + 1]
                  : [],
              );
            void navigate("/slides/" + saved.id, {
              replace: true,
              state: missing.length ? { ...state, missingVisuals: missing.join(", ") } : state,
            });
          }}
        />
      )}
    </>
  );
}
