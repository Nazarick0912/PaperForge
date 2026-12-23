import { useMemo, useState } from "react";
import { exportFilename, slidePresentation } from "@paperforge/shared";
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
  const pages = useMemo(() => {
    const result = toCanonical(deck, base);
    if (!result.ok) return;
    return result.value.sections.flatMap(({ slides }) =>
      slides.map((slide) => slidePresentation.layout(slide, deck.theme).length),
    );
  }, [deck, base]);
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
