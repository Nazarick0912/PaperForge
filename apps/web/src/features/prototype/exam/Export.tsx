import { useEffect } from "react";
import { Figure } from "../figures";

import type { ExamPaper, FigureId } from "../types";
import { DocThumb, ExportDialog } from "../ui";
import { moodleBlock, moodleXML } from "./moodle";
import { usePagination, Sheets } from "./Preview";

type Format = "question" | "scheme" | "xml";
interface OutputProps {
  question: ReturnType<typeof usePagination>;
  doc: ExamPaper;
  preview: boolean;
  scheme: boolean;
  zoom: string;
  exporting: boolean;
  queued: boolean;
  printed: () => void;
  close: () => void;
  show: (scheme: boolean) => void;
}

function download(doc: ExamPaper, filename: string) {
  const figures: Partial<Record<FigureId, string>> = {};
  document.querySelectorAll<SVGElement>(".ex-attachments svg").forEach((svg) => {
    const text = new XMLSerializer().serializeToString(svg);
    const id = svg.parentElement!.getAttribute("data-id") as FigureId;
    figures[id] = btoa(
      Array.from(new TextEncoder().encode(text), (v) => String.fromCharCode(v)).join(""),
    );
  });
  const url = URL.createObjectURL(
    new Blob([moodleXML(doc, figures)], { type: "application/xml;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.download = filename;
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function Output({
  question,
  doc,
  preview,
  scheme,
  zoom,
  exporting,
  queued,
  printed,
  close,
  show,
}: OutputProps) {
  const marking = usePagination(doc, true, scheme || exporting);
  const sheets = scheme ? marking.sheets : question.sheets;
  useEffect(() => {
    if (!queued || !preview || !sheets.length) return;
    const frame = requestAnimationFrame(() => {
      window.print();
      printed();
    });
    return () => cancelAnimationFrame(frame);
  }, [queued, preview, sheets.length, printed]);
  const prefix = (doc.courseCode + " " + doc.title)
    .trim()
    .replace(/[\\/:*?"<>|]/g, "-")
    .slice(0, 110);
  const filename = prefix + ".xml";
  const questions = doc.sections.flatMap((s) => s.questions);
  const figures = [...new Set(questions.flatMap((q) => (q.figureId ? [q.figureId] : [])))];
  const printHint = "Choose Save as PDF when printing.";
  return (
    <>
      {marking.ruler}
      {preview && <Sheets zoom={zoom} sheets={sheets} />}
      {exporting && (
        <div className="ex-attachments" hidden>
          {figures.map((id) => (
            <div data-id={id} key={id}>
              <Figure id={id} question />
            </div>
          ))}
        </div>
      )}
      <ExportDialog<Format>
        open={exporting}
        initialFormat={scheme ? "scheme" : "question"}
        doc={doc}
        onClose={close}
        formats={[
          {
            id: "question",
            label: "Question paper PDF",
            filename: prefix + " - Questions.pdf",
            hint: printHint,
            count: question.sheets.length,
            actionLabel: "Print",
          },
          {
            id: "scheme",
            label: "Marking scheme PDF",
            filename: prefix + " - Marking scheme.pdf",
            hint: printHint,
            count: marking.sheets.length,
            actionLabel: "Print",
          },
          {
            id: "xml",
            label: "Moodle XML",
            blocked: moodleBlock(doc),
            filename,
            count: questions.length,
            unit: "question",
            actionLabel: "Download",
            hint: "Essay and multiple-choice questions with grading notes.",
          },
        ]}
        render={(id) => (
          <DocThumb>{id === "scheme" ? marking.sheets[0] : question.sheets[0]}</DocThumb>
        )}
        perform={(id) => {
          if (id === "xml") download(doc, filename);
          else {
            const pages = id === "scheme" ? marking.sheets : question.sheets;
            if (!pages.length) throw new Error("Waiting for fonts");
            show(id === "scheme");
          }
        }}
      />
    </>
  );
}
