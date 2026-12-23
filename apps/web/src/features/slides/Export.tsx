import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { ExportDialog } from "../../components/studio";
import { downloadSlideDeck } from "../../lib/api/slides";
import {
  getWorkspace,
  issueSearch,
  outstanding,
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
  save: () => Promise<boolean>;
  close: () => void;
}) {
  const state = useWorkspace();
  const rows = positions(deck.sections);
  const request = useRef<AbortController | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => () => request.current?.abort(), []);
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
  async function perform() {
    const controller = (request.current = new AbortController());
    if (!(await save()))
      throw new Error(getWorkspace().errors[deck.id] ?? "Save your changes before exporting.");
    if (controller.signal.aborted) return;
    try {
      const { file, filename } = await downloadSlideDeck(deck.id, controller.signal);
      if (controller.signal.aborted) return;
      const link = document.createElement("a");
      const href = URL.createObjectURL(file);
      link.href = href;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(href), 30000);
    } catch (error) {
      setFailed(true);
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
          filename: deck.title + ".pptx",
          count: rows.length,
          unit: "slide",
          actionLabel: "Download .pptx",
          hint: "Saves your changes before downloading.",
          blocked: outstanding(deck, state.reviews).length
            ? "Finish the items above before exporting."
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
