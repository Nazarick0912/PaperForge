import { useEntryScroll } from "../ui/entry";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ExamPaper } from "../types";
import { measure, paginate, type Slice } from "./pagination";
import { Masthead } from "./Masthead";
import { numbered } from "./tree";
import { Question, SectionHeading } from "./Paper";
import "./preview.css";

function blocksFor(doc: ExamPaper, scheme: boolean) {
  const blocks: ReactNode[] = [];
  numbered(doc).forEach(({ section, questions }, i) => {
    const heading = <SectionHeading section={section} index={i} />;
    if (!questions.length) blocks.push(<div key={section.id}>{heading}</div>);
    questions.forEach(({ q, n }, j) =>
      blocks.push(
        <div key={q.id}>
          {j === 0 && heading}
          <Question
            q={q}
            n={n}
            scheme={scheme}
            format={doc.format}
            total={doc.targetMarks}
            space={section.answerSpace}
          />
        </div>,
      ),
    );
  });
  return blocks.map((block, i) => (
    <div key={i}>
      {block}
      {i === blocks.length - 1 && <p className="ex-end">- oooOooo -</p>}
    </div>
  ));
}
export function usePagination(doc: ExamPaper, scheme: boolean, enabled = true) {
  const root = useRef<HTMLDivElement>(null);
  const blocks = useMemo(() => (enabled ? blocksFor(doc, scheme) : []), [doc, scheme, enabled]);
  const [result, setResult] = useState<{ blocks: ReactNode[]; pages: Slice[][] }>();
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    let active = true;
    // Start font loads before waiting for them.
    el.getBoundingClientRect();
    void (document.fonts?.ready ?? Promise.resolve()).then(() => {
      if (active) setResult({ blocks, pages: paginate(Array.from(el.children, measure)) });
    });
    return () => {
      active = false;
    };
  }, [blocks]);
  const ruler = enabled && (
    <div ref={root} inert aria-hidden className="ex-ruler ex-paper">
      {blocks}
    </div>
  );
  const pages = result?.blocks === blocks ? result.pages : undefined;
  const count = (pages?.length ?? 0) + 1;
  const sheets = pages
    ? [
        <Sheet key="cover" doc={doc} scheme={scheme} number={1} count={count}>
          <Masthead doc={doc} scheme={scheme} count={count} />
        </Sheet>,
        ...pages.map((page, i) => (
          <Sheet key={i} doc={doc} scheme={scheme} number={i + 2} count={count}>
            {page.map(({ index, offset, height }) => (
              <div className="ex-slice" key={index} style={{ height, overflow: "hidden" }}>
                <div style={{ transform: offset ? "translateY(-" + offset + "px)" : undefined }}>
                  {blocks[index]}
                </div>
              </div>
            ))}
          </Sheet>
        )),
      ]
    : [];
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
      {number > 1 && (
        <div className="ex-running">
          <span>
            {doc.format.confidential && (
              <b>
                <u>SULIT</u>
              </b>
            )}
          </span>
          <span>- {number} -</span>
          <span>{doc.courseCode}</span>
        </div>
      )}
      {children}
      <footer>
        {scheme && <b className="text-ed-redink">Marking scheme</b>}
        <div>
          {number < count && <div>...{number + 1}/-</div>}
          {doc.format.confidential && (
            <b>
              <u>SULIT</u>
            </b>
          )}
        </div>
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
