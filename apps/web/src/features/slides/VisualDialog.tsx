import { useEffect, useState } from "react";
import { Code2, Image, Network, Sigma, Table2 } from "lucide-react";
import {
  SlideVisualSchema,
  slideFigures,
  slidePresentation,
  type SlideFigure,
  type SlideVisual,
  type SourceReference,
  type SourceVisualAsset,
} from "@paperforge/shared";
import { Button, Dialog, TextArea, TextField } from "../../components/studio";
import { SlidePreview } from "../../components/studio/SlidePreview";
import { measureEquation, EquationPreview } from "../../components/studio/VisualPreview";
import { SourceFigure } from "../../components/studio/SourceFigure";
import { requestSource } from "../../lib/api/sources";
import { useLibrary, type SlideDoc, type SlidesDoc } from "../../lib/workspace";
import { fitVisualBox, useBoxCitations } from "./visualBoxes";
import { previewSlide } from "./deck";
import { TableFields, DiagramFields, linked, ordered } from "./VisualFields";

type Content = Extract<SlideDoc, { layout: "titleAndContent" }>;
type Kind = SlideVisual["kind"];
const kinds = [
  ["figure", "Figure", Image],
  ["table", "Table", Table2],
  ["diagram", "Diagram", Network],
  ["code", "Code", Code2],
  ["maths", "Maths", Sigma],
] as const;

export function figureReferences(
  references: SourceReference[],
  previous?: SlideFigure,
  visual?: SlideFigure,
) {
  const same = (ref: SourceReference, figure: SlideFigure) =>
    ref.documentId.toLowerCase() === figure.citation.documentId.toLowerCase() &&
    ref.segmentId?.toLowerCase() === figure.citation.segmentId.toLowerCase();
  const refs = references.filter(
    (r) => previous?.kind !== "figure" || !previous.citationAdded || !same(r, previous),
  );
  if (visual?.kind === "figure") {
    const figure = visual;
    const added = !refs.some((r) => same(r, figure));
    if (added) refs.push(figure.citation);
    visual = { ...figure };
    if (added) visual.citationAdded = true;
    else delete visual.citationAdded;
  }
  return { sourceReferences: refs, figure: visual };
}

export function withVisual(slide: Content, visual?: SlideVisual): Content {
  const { sourceReferences, figure } = figureReferences(
    slide.sourceReferences,
    slide.visual?.kind === "figure" ? slide.visual : undefined,
    visual?.kind === "figure" ? visual : undefined,
  );
  const result = { ...slide, sourceReferences, visual: figure ?? visual };
  if (!visual) delete result.visual;
  return result;
}
type Choice = { figure: SlideFigure; asset: SourceVisualAsset; name: string; location: string };
export function Figures({
  deck,
  scope,
  value,
  onChange,
}: {
  deck?: SlidesDoc;
  scope?: SourceReference[];
  value?: SlideFigure;
  onChange: (figure: SlideFigure) => void;
}) {
  const { sources } = useLibrary();
  const ids = new Set(
    (deck
      ? [
          ...deck.sourceReferences,
          ...deck.sections.flatMap((s) => [
            ...s.sourceReferences,
            ...s.slides.flatMap((slide) => slide.sourceReferences),
          ]),
        ]
      : (scope ?? [])
    ).map((r) => r.documentId.toLowerCase()),
  );
  const key = JSON.stringify(ids.size ? [...ids] : sources.map((s) => s.id));
  const [choices, setChoices] = useState<Choice[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const rows: Choice[] = [];
      for (const id of JSON.parse(key) as string[]) {
        if (controller.signal.aborted) return;
        try {
          const { source } = await requestSource(id, controller.signal);
          for (const { asset, location, citation, reading } of slideFigures(source)) {
            rows.push({
              asset,
              name: source.fileName,
              location,
              figure: {
                kind: "figure",
                assetId: asset.id,
                citation,
                altText: reading.replace(/\s+/g, " ").slice(0, 240),
              },
            });
          }
        } catch {
          if (!controller.signal.aborted) setFailed(true);
        }
      }
      if (!controller.signal.aborted) setChoices(rows);
    }
    void load();
    return () => controller.abort();
  }, [key]);
  const available = choices?.filter(
    ({ figure: { citation } }) =>
      !scope ||
      scope.some(
        (r) =>
          r.documentId.toLowerCase() === citation.documentId.toLowerCase() &&
          (!r.segmentId || r.segmentId.toLowerCase() === citation.segmentId.toLowerCase()),
      ),
  );
  return (
    <>
      {deck && value && (
        <TextField
          label="Alt text"
          maxLength={240}
          value={value.altText}
          onChange={(e) => onChange({ ...value, altText: e.target.value })}
        />
      )}
      {failed && <p role="alert">Some sources are unavailable.</p>}
      {!available ? (
        <p role="status">Finding source figures…</p>
      ) : !available.length ? (
        <p className="text-sm text-ed-ink-2">
          No figures are available from these sources. Choose another visual or use a source with an
          extracted figure.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          {available.map(({ figure, asset, name, location }) => (
            <button
              type="button"
              className="grid gap-1 rounded-ed-control border border-ed-line p-2 text-left text-sm aria-pressed:border-ed-accent aria-pressed:ring-1 aria-pressed:ring-ed-accent"
              key={figure.assetId}
              aria-pressed={value?.assetId === figure.assetId}
              onClick={() => onChange(figure)}
            >
              <span className="block h-24 overflow-auto bg-ed-desk">
                <SourceFigure figure={figure} choice={asset} />
              </span>
              <strong className="wrap-anywhere">{name}</strong>
              {location}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
export function VisualDialog({
  slide,
  deck,
  close,
  apply,
}: {
  slide: Content;
  deck: SlidesDoc;
  close: () => void;
  apply: (visual?: SlideVisual, citation?: string) => void;
}) {
  const [kind, setKind] = useState<Kind>(slide.visual?.kind ?? "table");
  const [drafts, setDrafts] = useState<Partial<Record<Kind, SlideVisual>>>(() => ({
    table: {
      kind: "table",
      header: ["", ""],
      rows: [
        ["", ""],
        ["", ""],
      ],
    },
    diagram: linked("process", ["", "", ""]),
    code: { kind: "code", block: { type: "codeBlock", text: "" } },
    maths: { kind: "maths", block: { type: "blockMath", latex: "" } },
    ...(slide.visual
      ? {
          [slide.visual.kind]:
            slide.visual.kind === "diagram" ? ordered(slide.visual) : slide.visual,
        }
      : {}),
  }));
  const draft = drafts[kind];
  const update = (v: SlideVisual) => setDrafts({ ...drafts, [v.kind]: v });
  const parsed = SlideVisualSchema.safeParse(draft);
  const changed = parsed.success ? withVisual(slide, parsed.data) : undefined;
  const credits = useBoxCitations(changed ? [changed] : []);
  const citation = changed && credits.citation(changed);
  const next = changed && fitVisualBox(changed, deck.theme, citation);
  const preview = next && previewSlide(next);
  const pages = preview && slidePresentation.layout(preview, deck.theme, measureEquation);
  const error = pages?.find((page) => page.visual)?.visual?.error;
  const codeTooLong = draft?.kind === "code" && !!draft.block.text.trim() && !parsed.success;
  return (
    <Dialog
      open
      title={slide.visual ? "Edit visual" : "Add visual"}
      onClose={close}
      className="w-[980px] max-w-[calc(100vw-1rem)]"
      footer={
        <>
          {slide.visual && (
            <Button className="mr-auto text-ed-danger" variant="ghost" onClick={() => apply()}>
              Remove visual
            </Button>
          )}
          <Button onClick={close}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!next || !!error || credits.pending}
            onClick={() => next && apply(next.visual, citation)}
          >
            {slide.visual ? "Apply changes" : "Insert visual"}
          </Button>
        </>
      }
    >
      <div className="mb-5 flex flex-wrap gap-1.5" role="group" aria-label="Visual type">
        {kinds.map(([k, name, Icon]) => (
          <Button
            key={k}
            compact
            aria-pressed={kind === k}
            variant={kind === k ? "primary" : "secondary"}
            onClick={() => setKind(k)}
          >
            <Icon />
            {name}
          </Button>
        ))}
      </div>
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[1.35fr_1fr]">
        <div className="grid min-w-0 gap-3">
          {kind === "figure" && (
            <Figures
              deck={deck}
              value={draft?.kind === "figure" ? draft : undefined}
              onChange={update}
            />
          )}
          {draft?.kind === "table" && <TableFields value={draft} onChange={update} />}
          {draft?.kind === "diagram" && <DiagramFields value={draft} onChange={update} />}
          {draft?.kind === "code" && (
            <TextArea
              label="Code"
              rows={10}
              className="font-mono whitespace-pre [tab-size:4]"
              spellCheck={false}
              value={draft.block.text}
              hint="Tabs span four columns. Long lines wrap with an indent."
              error={codeTooLong ? "Shorten the code to fit one slide at 12 pt." : undefined}
              onChange={(e) =>
                update({ ...draft, block: { type: "codeBlock", text: e.target.value } })
              }
            />
          )}
          {draft?.kind === "maths" && (
            <>
              <TextArea
                label="LaTeX"
                rows={4}
                className="font-mono"
                maxLength={512}
                spellCheck={false}
                value={draft.block.latex}
                hint="Enter the equation without dollar signs."
                onChange={(e) =>
                  update({ ...draft, block: { type: "blockMath", latex: e.target.value } })
                }
              />
              {parsed.success && !error && (
                <div className="overflow-x-auto py-3">
                  <EquationPreview visual={draft} />
                </div>
              )}
            </>
          )}
          {error && (
            <p className="text-sm text-ed-danger" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="grid min-w-0 gap-2">
          <h3 className="text-sm font-semibold text-ed-ink-2">Slide preview</h3>
          {preview && !error ? (
            <SlidePreview key={kind} slide={preview} theme={deck.theme} />
          ) : (
            <div className="grid aspect-video place-items-center rounded-ed-control bg-ed-desk px-5 text-center text-sm text-ed-ink-2">
              {error
                ? "Check the visual to see its preview."
                : kind === "table"
                  ? "Fill in the column headers to preview the table."
                  : kind === "diagram"
                    ? "Fill in each label to preview the diagram."
                    : kind === "figure"
                      ? "Choose a figure and enter alt text."
                      : kind === "code"
                        ? "Enter code to preview it on the slide."
                        : "Enter a formula to preview the equation."}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
