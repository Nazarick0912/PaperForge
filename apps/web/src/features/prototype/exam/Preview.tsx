import { useEntryScroll } from "../ui/entry";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ExamPaper } from "../types";
import { fillAnswerSpace, measure, paginate, type Slice } from "./pagination";
import { Masthead, Question, SectionHeading } from "./Paper";
import "./preview.css";

function blocksFor(doc: ExamPaper, scheme: boolean) {
  const blocks: ReactNode[] = [
    <div key="header">
      <Masthead doc={doc} scheme={scheme} candidate />
    </div>,
  ];
  let n = 0;
  const questions = new Map<
    number,
    { number: number; render: (extraLines?: number[]) => ReactNode }
  >();
  doc.sections.forEach((s, index) => {
    blocks.push(
      <div key={s.id} data-heading={s.questions.length ? "" : undefined}>
        <SectionHeading section={s} index={index} />
      </div>,
    );
    s.questions.forEach((q) => {
      const number = ++n;
      const render = (extraLines?: number[]) => (
        <div key={q.id}>
          <Question q={q} n={number} scheme={scheme} extraLines={extraLines} />
        </div>
      );
      questions.set(blocks.length, { number, render });
      blocks.push(render());
    });
  });
  return { blocks, questions };
}
export function usePagination(doc: ExamPaper, scheme: boolean) {
  const root = useRef<HTMLDivElement>(null);
  const { blocks, questions } = useMemo(() => blocksFor(doc, scheme), [doc, scheme]);
  const [result, setResult] = useState<{ blocks: ReactNode[]; pages: Slice[][] }>();
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    let active = true;
    // Force layout before reading fonts.ready so KaTeX font loads have started.
    el.getBoundingClientRect();
    void (document.fonts?.ready ?? Promise.resolve()).then(() => {
      if (!active) return;
      const measurements = Array.from(el.children, measure);
      const pages = paginate(measurements);
      setResult({ blocks, pages: scheme ? pages : fillAnswerSpace(pages, measurements) });
    });
    return () => {
      active = false;
    };
  }, [blocks, scheme]);
  const pages = result?.blocks === blocks ? result.pages : [];
  const ruler = (
    <div ref={root} inert aria-hidden className="ex-ruler ex-paper">
      {blocks.map((block, i) =>
        i === blocks.length - 1 ? (
          <div key="last">
            {block}
            <p className="ex-end">End of paper</p>
          </div>
        ) : (
          block
        ),
      )}
    </div>
  );
  const sheets = pages.map((page, i) => (
    <Sheet key={i} doc={doc} scheme={scheme} number={i + 1} count={pages.length}>
      {page[0]!.offset > 0 && questions.has(page[0]!.index) && (
        <div className="ex-continuation">
          Question {questions.get(page[0]!.index)?.number} (continued)
        </div>
      )}
      {page.map(({ index, offset, height, extraLines }) => (
        <div key={index} style={{ height, overflow: "hidden" }}>
          <div style={{ transform: offset ? "translateY(-" + offset + "px)" : undefined }}>
            {extraLines?.length ? questions.get(index)?.render(extraLines) : blocks[index]}
            {index === blocks.length - 1 && i === pages.length - 1 && (
              <p className="ex-end">End of paper</p>
            )}
          </div>
        </div>
      ))}
    </Sheet>
  ));
  return { ruler, sheets };
}
function Sheet({
  doc,
  scheme,
  number,
  count,
  children,
}: {
  doc: ExamPaper;
  scheme: boolean;
  number: number;
  count: number;
  children: ReactNode;
}) {
  return (
    <article className="ex-sheet ex-paper">
      {children}
      <footer>
        <span>{doc.courseCode}</span>
        {scheme && <span className="text-ed-redink">Marking scheme</span>}
        <span>{count ? "Page " + number + " of " + count : "Page 1"}</span>
      </footer>
    </article>
  );
}
export function Sheets({ sheets, zoom }: { sheets: ReactNode[]; zoom: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const restore = useEntryScroll("preview");
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      setScale(Math.min(1, el.getBoundingClientRect().width / ((210 * 96) / 25.4)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const ready = !!sheets.length;
  useLayoutEffect(() => {
    const el = ref.current?.parentElement;
    if (el && ready) return restore(el);
  }, [ready, restore]);
  return (
    <div className="ex-spread" data-zoom={zoom} ref={ref}>
      {sheets.map((page, i) => (
        <div className="ex-frame" key={i}>
          <div className="ex-transform" style={{ transform: "scale(" + scale + ")" }}>
            {page}
          </div>
        </div>
      ))}
    </div>
  );
}
