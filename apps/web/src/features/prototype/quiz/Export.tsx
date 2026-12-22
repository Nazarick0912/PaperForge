import { useState, useRef, useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import type { Quiz } from "../types";
import { ExportDialog } from "../ui";
import { moodle } from "./moodle";
import { Paper, QuizCover } from "./Paper";

function countPages(sheet: Element) {
  // A4 minus top and bottom margins, converted from millimetres to CSS pixels.
  const height = ((297 - 2 * 17) * 96) / 25.4;
  let pages = 1,
    used = 0;
  for (const block of sheet.children) {
    const h = block.getBoundingClientRect().height;
    if (used > 0 && used + h > height) {
      pages++;
      used = 0;
    }
    used += h;
    while (used > height) {
      pages++;
      used -= height;
    }
  }
  return pages;
}
export function QuizExport({ doc, open, close }: { doc: Quiz; open: boolean; close: () => void }) {
  const measure = useRef<HTMLDivElement>(null);
  const [counts, setCounts] = useState<number[]>([]);
  useLayoutEffect(() => {
    if (!open) return;
    function measurePages() {
      if (measure.current) setCounts(Array.from(measure.current.children, countPages));
    }
    void document.fonts?.ready.then(measurePages);
  }, [doc, open]);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => {
      request.current?.abort();
    },
    [open, doc.id],
  );
  const [key, show] = useState(false);
  useLayoutEffect(() => {
    if (!key) return;
    const reset = () => show(false);
    window.addEventListener("afterprint", reset);
    return () => window.removeEventListener("afterprint", reset);
  }, [key]);
  const name = doc.title.trim().replaceAll(/[\\/:*?"<>|]/g, "_") || "Quiz";
  const pdf = { actionLabel: "Print", hint: "Choose Save as PDF when printing." };
  return (
    <>
      <div className="hidden print:block" style={{ page: "quizSheet" }}>
        <style>
          {
            '@media print {html,body {background:transparent!important} a[href="#ed-main"]{display:none!important}} @page quizSheet {size:A4; margin:17mm; @bottom-center {content:"Page " counter(page) " of " counter(pages);font:10pt Georgia;}}'
          }
        </style>
        <Paper doc={doc} answers={key} />
      </div>
      {open && (
        <div
          ref={measure}
          aria-hidden
          inert
          className="invisible fixed top-0 left-0 h-0 w-[176mm] overflow-hidden print:hidden"
        >
          <Paper doc={doc} answers={false} />
          <Paper doc={doc} answers />
        </div>
      )}
      <ExportDialog
        open={open}
        doc={doc}
        onClose={close}
        formats={[
          { id: "paper", label: "Quiz PDF", filename: name + ".pdf", count: counts[0], ...pdf },
          {
            id: "key",
            label: "Answer key PDF",
            filename: name + " answer key.pdf",
            count: counts[1],
            ...pdf,
          },
          {
            id: "xml",
            label: "Moodle XML",
            filename: name + ".xml",
            actionLabel: "Download",
            count: doc.questions.length,
            unit: "question",
            hint: "Short answers are imported as essays for manual marking.",
          },
        ]}
        render={(id) => <QuizCover doc={doc} answers={id === "key"} />}
        perform={async (id) => {
          if (id === "xml") {
            const a = document.createElement("a");
            a.href = URL.createObjectURL(
              new Blob([moodle(doc)], { type: "application/xml;charset=utf-8" }),
            );
            a.download = name + ".xml";
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 10000);
          } else {
            const current = new AbortController();
            request.current = current;
            await document.fonts?.ready;
            if (current.signal.aborted) throw new Error("Print cancelled");
            flushSync(() => show(id === "key"));
            try {
              window.print();
            } catch (error) {
              show(false);
              throw error;
            }
          }
        }}
      />
    </>
  );
}
