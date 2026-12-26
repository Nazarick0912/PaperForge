import { loadCitation, measureEquation } from "../../components/studio/VisualPreview";
import { requestSource, requestVisualPreview } from "../../lib/api/sources";
import { useEffect, useMemo, useState } from "react";
import { exportFilename, slidePresentation, slideFigures } from "@paperforge/shared";
import { Link, useLocation } from "react-router";
import { ExportDialog } from "../../components/studio";
import { downloadSlideDeck } from "../../lib/api/slides";
import {
  getWorkspace,
  issueSearch,
  toCanonical,
  useWorkspace,
  type SlidesDoc,
} from "../../lib/workspace";
import { positions } from "./deck";

const unsupported = (text: string) =>
  /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(text);

export function DeckExport({
  deck,
  save,
  close,
}: {
  deck: SlidesDoc;
  save: (signal: AbortSignal) => Promise<boolean>;
  close: () => void;
}) {
  const state = useWorkspace();
  const rows = positions(deck.sections);
  const base = state.bases[deck.id];
  const layout = useMemo(() => {
    const result = toCanonical(deck, base);
    if (!result.ok) return;
    return slidePresentation.layoutDeck(result.value, measureEquation);
  }, [deck, base]);
  const pages = layout?.map(({ pages }) => pages.length);
  const [checked, setChecked] = useState<{ layout: typeof layout; error?: string }>();
  const hasVisuals = layout?.some(({ pages }) => pages.some((page) => page.visual));
  useEffect(() => {
    if (!layout || !hasVisuals) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function check() {
      for (const { slide, pages } of layout ?? []) {
        if (signal.aborted) return;
        const area = pages.find((page) => page.visual)?.visual;
        if (!area) continue;
        const { visual, error, citation } = area;
        const problem = (reason: string) => "Slide “" + slide.title + "”. " + reason;
        if (error) return problem(error);
        if (visual.kind === "figure") {
          try {
            const { source } = await requestSource(visual.citation.documentId, signal);
            const choice = slideFigures(source).find(
              (c) =>
                c.asset.id.toLowerCase() === visual.assetId.toLowerCase() &&
                c.citation.segmentId.toLowerCase() === visual.citation.segmentId.toLowerCase(),
            );
            if (!choice) throw new Error();
            await requestVisualPreview(source.id, choice.asset, signal);
          } catch {
            return problem("The figure is unavailable. Replace or remove it before exporting.");
          }
        }
        if (citation) {
          try {
            await loadCitation(slide.sourceReferences, citation, deck.theme, signal);
          } catch (e) {
            return problem(e instanceof Error ? e.message : "Check the slide sources.");
          }
        }
      }
    }
    void check().then((error) => {
      if (!signal.aborted) setChecked({ layout, error });
    });
    return () => controller.abort();
  }, [layout, hasVisuals, deck.theme]);
  const checking = hasVisuals && checked?.layout !== layout;
  const error = checked?.layout === layout ? checked?.error : undefined;
  const continued = pages?.flatMap((size, index) => (size > 1 ? [index + 1] : [])) ?? [];
  const filename = exportFilename(deck.title, "pptx");
  const [failed, setFailed] = useState(false);
  const invalid = rows.findIndex(({ slide }) =>
    [
      slide.title,
      slide.subtitle,
      slide.speakerNotes,
      ...(slide.layout === "titleAndContent"
        ? [slide.body]
        : slide.layout === "twoColumn"
          ? [
              slide.leftColumn.heading,
              slide.leftColumn.content,
              slide.rightColumn.heading,
              slide.rightColumn.content,
            ]
          : slide.layout === "callout"
            ? [slide.statement, slide.explanation]
            : []),
    ].some((text) => text && unsupported(text)),
  );
  async function perform(_: "pptx", signal: AbortSignal) {
    if (getWorkspace().workingCopies[deck.id] && !(await save(signal)))
      throw new Error(getWorkspace().errors[deck.id] ?? "Save your changes before exporting.");
    signal.throwIfAborted();
    if (getWorkspace().workingCopies[deck.id])
      throw new Error("Save your latest changes before exporting.");
    try {
      const file = await downloadSlideDeck(deck.id, signal);
      signal.throwIfAborted();
      const link = document.createElement("a");
      const href = URL.createObjectURL(file);
      link.href = href;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(href), 30000);
    } catch (error) {
      if (!signal.aborted) setFailed(true);
      throw error;
    }
  }
  const { state: origin } = useLocation();
  return (
    <ExportDialog
      open
      onClose={close}
      doc={deck}
      disabled={checking || !!error}
      perform={perform}
      formats={[
        {
          id: "pptx",
          label: "PowerPoint (.pptx)",
          filename,
          count: pages?.reduce((total, size) => total + size, 0),
          unit: "slide",
          hint: continued.length
            ? (continued.length === 1
                ? "Slide " + continued[0] + " continues"
                : "Slides " + continued.join(", ") + " continue") +
              " across multiple PowerPoint slides."
            : undefined,
        },
      ]}
    >
      {checking && <p role="status">Checking visuals…</p>}
      {error && (
        <p role="alert" className="text-ed-danger text-sm">
          {error}
        </p>
      )}
      {failed && invalid >= 0 && (
        <Link
          className="underline"
          replace
          state={origin}
          to={{ search: issueSearch(deck, { itemId: rows[invalid]!.slide.id, text: "" }) }}
          onClick={close}
        >
          Check slide {invalid + 1} for unsupported characters
        </Link>
      )}
    </ExportDialog>
  );
}
