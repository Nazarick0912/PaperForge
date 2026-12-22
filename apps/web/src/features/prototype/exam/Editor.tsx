import { RewriteNotice } from "../ui/Workflow";
import { useEntryState } from "../ui/entry";
import { useState, useEffect } from "react";
import {
  SlidersHorizontal,
  Eye,
  PenLine,
  Check,
  PanelLeft,
  PanelLeftClose,
  Printer,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { paperMarks, useDraftEditor } from "../store";
import type { ExamPaper } from "../types";
import {
  Button,
  Checkbox,
  EditorBar,
  EmptyState,
  IconButton,
  SegmentedControl,
  Select,
} from "../ui";
import { FormatPanel } from "./FormatPanel";
import { usePagination } from "./Preview";
import { Output } from "./Export";
import { mismatch } from "./generation";
import { NumberInText } from "./Fields";
import { Desk } from "./Desk";
import "./editor.css";

const hub = "/prototype/exams";
export function ExamEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const preview = params.get("view") === "preview";
  const editor = useDraftEditor<ExamPaper>(id ?? "", preview);
  const doc = editor.doc;
  const back = () => navigate(hub);
  if (!doc || doc.kind !== "exam")
    return (
      <EmptyState title="Exam not found" action={<Button onClick={back}>Go to exams</Button>} />
    );
  return <Editor key={doc.id} doc={doc} editor={editor} preview={preview} back={back} />;
}
function Editor({
  doc,
  editor,
  preview,
  back,
}: {
  doc: ExamPaper;
  editor: ReturnType<typeof useDraftEditor<ExamPaper>>;
  preview: boolean;
  back: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const [scheme, setScheme] = useEntryState("scheme", false);
  const marking = params.get("field")?.startsWith("marking-");
  const [previousMarking, setPreviousMarking] = useState<boolean | undefined>();
  if (previousMarking !== marking) {
    setPreviousMarking(marking);
    if (marking) setScheme(true);
  }
  function toggleScheme() {
    setScheme(!scheme);
    if (params.has("field")) {
      const next = new URLSearchParams(params);
      next.delete("field");
      setParams(next, { replace: true });
    }
  }
  const [zoom, setZoom] = useEntryState("zoom", "width");
  const [outline, setOutline] = useEntryState("outline", true);
  const [exporting, setExporting] = useState(false);
  const [queued, setQueued] = useState(false);
  const [formatOpen, setOpen] = useState(false);
  const [stable, setStable] = useState(doc);
  useEffect(() => {
    const timer = setTimeout(() => setStable(doc), 300);
    return () => clearTimeout(timer);
  }, [doc]);
  const question = usePagination(preview || exporting ? doc : stable, false);
  const pages = question.sheets.length;
  const actual = paperMarks(doc);
  const difference = mismatch(actual, doc.targetMarks);
  function view(preview: boolean) {
    if (!preview) setQueued(false);
    const next = new URLSearchParams(params);
    next.delete("field");
    if (preview) {
      editor.suspendShortcuts();
      next.set("view", "preview");
    } else next.delete("view");
    setParams(next, { replace: true });
  }
  return (
    <div className="ex-stage flex h-dvh min-w-0 flex-col">
      <EditorBar
        doc={doc}
        onStatus={(value) =>
          editor.update((d) => {
            d.status = value;
          })
        }
        onTitleChange={(value) =>
          editor.update(
            (d) => {
              d.title = value;
            },
            { coalesceKey: "title" },
          )
        }
        onBack={back}
        dirty={editor.dirty}
        canUndo={editor.canUndo}
        canRedo={editor.canRedo}
        onUndo={editor.undo}
        onRedo={editor.redo}
        onSave={editor.save}
        onExport={() => setExporting(true)}
      >
        <IconButton
          label={preview ? "Edit" : "Print preview"}
          className="sm:hidden"
          onClick={() => view(!preview)}
        >
          {preview ? <PenLine /> : <Eye />}
        </IconButton>
        <div className="max-sm:hidden">
          <SegmentedControl
            label="View"
            value={preview ? "preview" : "edit"}
            onChange={(value) => view(value === "preview")}
            options={[
              { value: "edit", label: "Edit" },
              { value: "preview", label: "Print preview" },
            ]}
          />
        </div>
      </EditorBar>
      <div className="ex-options print:hidden">
        {!preview ? (
          <div className="flex items-center gap-3">
            <Button
              compact
              variant="ghost"
              className="hidden md:inline-flex"
              aria-expanded={outline && !formatOpen}
              onClick={() => {
                setOutline(formatOpen || !outline);
                setOpen(false);
              }}
            >
              {outline && !formatOpen ? <PanelLeftClose /> : <PanelLeft />}Outline
            </Button>
            <Checkbox
              className="whitespace-nowrap"
              label="Marking scheme"
              checked={scheme}
              onChange={toggleScheme}
            />
          </div>
        ) : (
          <>
            <SegmentedControl
              label="Print version"
              value={scheme ? "scheme" : "question"}
              onChange={(value) => setScheme(value === "scheme")}
              options={[
                { value: "question", label: "Question paper" },
                { value: "scheme", label: "Marking scheme" },
              ]}
            />
            <div className="ml-auto flex items-center gap-2">
              <div className="hidden md:block">
                <Select aria-label="Zoom" value={zoom} onChange={(e) => setZoom(e.target.value)}>
                  <option value="width">Fit width</option>
                  <option value="page">Fit page</option>
                  <option value="100">100%</option>
                </Select>
              </div>
              <IconButton
                label={zoom === "100" ? "Fit width" : "Zoom to 100%"}
                className="md:hidden"
                onClick={() => setZoom(zoom === "100" ? "width" : "100")}
              >
                {zoom === "100" ? <ZoomOut /> : <ZoomIn />}
              </IconButton>
              <IconButton label="Print" onClick={() => window.print()}>
                <Printer />
              </IconButton>
            </div>
          </>
        )}
        <Button
          compact
          variant="ghost"
          aria-expanded={formatOpen}
          onClick={() => setOpen(!formatOpen)}
        >
          <SlidersHorizontal />
          Paper format
        </Button>
        {!preview && (
          <div
            role="status"
            className="ml-auto flex flex-wrap items-center justify-end gap-x-3 text-[13px]"
          >
            <span className="flex items-center gap-1.5 font-medium">
              {!difference && <Check size={15} className="text-ed-ok" />}
              <span className="whitespace-nowrap tabular-nums">
                {actual} of{" "}
                <NumberInText
                  label="Target marks"
                  value={doc.targetMarks}
                  change={(target) =>
                    editor.update(
                      (d) => {
                        d.targetMarks = target;
                      },
                      { coalesceKey: "targetMarks" },
                    )
                  }
                />{" "}
                marks
              </span>
            </span>
            {pages > 0 && (
              <span className="text-ed-ink-3">
                {pages} {pages === 1 ? "page" : "pages"}
              </span>
            )}
            {difference && <span className="text-ed-warn">{difference}</span>}
            <progress
              aria-label="Marks allocated"
              value={actual}
              max={doc.targetMarks}
              className="hidden h-1.5 w-24 sm:block"
            />
          </div>
        )}
      </div>
      {preview && <RewriteNotice doc={doc} />}
      {question.ruler}
      <div className="ex-work flex min-h-0 flex-1">
        {!preview && (
          <Desk
            count={pages}
            showScheme={() => setScheme(true)}
            key={doc.id}
            doc={doc}
            update={editor.update}
            scheme={scheme}
            outline={outline && !formatOpen}
          />
        )}

        {(preview || exporting) && (
          <div
            className={
              "ex-scroll " +
              (preview
                ? "min-h-0 flex-1 overflow-auto bg-ed-desk p-3 sm:p-7"
                : "h-0 overflow-hidden")
            }
          >
            <Output
              question={question}
              doc={doc}
              scheme={scheme}
              zoom={zoom}
              preview={preview}
              exporting={exporting}
              queued={queued}
              printed={() => setQueued(false)}
              close={() => setExporting(false)}
              show={(value) => {
                setQueued(true);
                setScheme(value);
                view(true);
              }}
            />
          </div>
        )}
        {formatOpen && (
          <FormatPanel doc={doc} update={editor.update} close={() => setOpen(false)} />
        )}
      </div>
    </div>
  );
}
