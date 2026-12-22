import { useRef, useState } from "react";
import { CheckCircle2, UploadCloud, X } from "lucide-react";
import { useWorkspace } from "../store";
import type { Source } from "../types";
import { Button, Dialog, FormatBadge, IconButton, Metadata, Select } from "../ui";
import { CoursePicker, otherCourse } from "./CoursePicker";
import { kinds } from "./library";
import { continueInBackground, enqueue, rejection, sizeLabel, sourceFor, stages } from "./uploads";

type UploadProps = { close: () => void; openSource: (id: string, replace?: boolean) => void };
export function UploadDialog({ close, openSource }: UploadProps) {
  const { sources } = useWorkspace();
  const [ids, setIds] = useState(() =>
    sources.filter((s) => s.status === "processing").map((s) => s.id),
  );
  const [files, setFiles] = useState<File[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [course, setCourse] = useState("");
  const [kind, setKind] = useState<Source["kind"]>("Lecture notes");
  const [thorough, setThorough] = useState(false);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const jobs = ids.flatMap((id) => sources.filter((s) => s.id === id));
  const done = jobs.every((s) => s.status === "ready");
  function leaveReading() {
    continueInBackground(ids, (id) => openSource(id, false));
    close();
  }
  function select(list: FileList) {
    const accepted = [...files];
    const rejected = [];
    for (const file of list) {
      const problem = rejection(file);
      if (problem) rejected.push(file.name + ". " + problem);
      else if (
        accepted.some(
          (f) =>
            f.name === file.name && f.size === file.size && f.lastModified === file.lastModified,
        )
      )
        rejected.push(file.name + " is already in the queue.");
      else accepted.push(file);
    }
    setFiles(accepted);
    setErrors(rejected);
  }
  function upload() {
    const batch = files.map((file) => sourceFor(file, course, kind));
    batch.forEach((source) => enqueue(source, thorough));
    setIds(batch.map((s) => s.id));
    setFiles([]);
    setErrors([]);
  }
  if (jobs.length)
    return (
      <Dialog
        open
        title={done ? "Added to your library" : "Reading documents"}
        onClose={leaveReading}
        footer={
          done ? (
            <>
              <Button onClick={() => setIds([])}>Upload another</Button>
              {jobs.length === 1 ? (
                <Button variant="primary" onClick={() => openSource(jobs[0]!.id)}>
                  Open source
                </Button>
              ) : (
                <Button variant="primary" onClick={close}>
                  Done
                </Button>
              )}
            </>
          ) : (
            <Button onClick={leaveReading}>Continue in background</Button>
          )
        }
      >
        <ul aria-live="polite" className="grid gap-5">
          {jobs.map((s) => (
            <li className="flex items-center gap-3" key={s.id}>
              <FormatBadge format={s.format} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium" title={s.filename}>
                  {s.filename}
                </p>
                {s.status === "ready" ? (
                  <div className="flex items-center gap-1 text-[13px] text-ed-accent">
                    <CheckCircle2 size={14} />
                    Ready
                  </div>
                ) : (
                  <>
                    <p className="text-[13px] text-ed-ink-2">{s.statusNote}</p>
                    <progress
                      className="h-1.5 w-full"
                      max={stages.length + 1}
                      value={stages.indexOf(s.statusNote ?? "") + 1}
                      aria-label={s.filename}
                    />
                  </>
                )}
              </div>
              {s.status === "ready" && jobs.length > 1 && (
                <Button compact onClick={() => openSource(s.id)}>
                  Open source
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Dialog>
    );
  return (
    <Dialog
      open
      title="Upload document"
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!files.length || course === otherCourse}
            onClick={upload}
          >
            Upload{files.length > 1 ? " " + files.length + " files" : ""}
          </Button>
        </>
      }
    >
      <div className="grid gap-5">
        <div className="min-w-0">
          <input
            ref={input}
            hidden
            type="file"
            multiple
            accept=".pdf,.docx,.pptx"
            aria-label="Choose documents"
            onChange={(e) => {
              if (e.target.files) select(e.target.files);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            className={
              "grid w-full justify-items-center gap-2 rounded-ed-panel border-2 border-dashed px-3 py-7 hover:border-ed-accent hover:bg-ed-accent-soft [&>*]:pointer-events-none " +
              (drag ? "border-ed-accent bg-ed-accent-soft" : "border-ed-line-strong bg-ed-canvas")
            }
            onClick={() => input.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              select(e.dataTransfer.files);
            }}
          >
            <UploadCloud size={26} className="text-ed-accent" />
            <span className="font-medium">
              {drag ? (
                "Drop to add files"
              ) : (
                <>
                  Drop files here or{" "}
                  <span className="text-ed-accent underline underline-offset-2">browse</span>
                </>
              )}
            </span>
            <Metadata
              className="justify-center text-[13px] text-ed-ink-3"
              items={["PDF, DOCX or PPTX", "Up to 50 MB each"]}
            />
          </button>
          {errors.length > 0 && (
            <div role="alert" className="mt-2 text-[13px] wrap-anywhere text-ed-danger">
              {errors.map((message, i) => (
                <p key={i}>{message}</p>
              ))}
            </div>
          )}
          {files.length > 0 && (
            <ul className="mt-3 divide-y divide-ed-line">
              {files.map((file, i) => (
                <li key={i} className="flex items-center gap-3 py-1">
                  <span className="min-w-0 flex-1 truncate" title={file.name}>
                    {file.name}
                  </span>
                  <span className="text-[13px] text-ed-ink-3">{sizeLabel(file.size)}</span>
                  <IconButton
                    compact
                    label={"Remove " + file.name}
                    onClick={() => {
                      setFiles(files.filter((f) => f !== file));
                      setErrors([]);
                    }}
                  >
                    <X />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <CoursePicker value={course} onChange={setCourse} emptyLabel="Auto-detect" showLabel />
          <Select
            label="Document type"
            value={kind}
            onChange={(e) => setKind(e.target.value as Source["kind"])}
          >
            {kinds.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </Select>
        </div>
        <fieldset className="grid gap-2">
          <legend className="mb-1.5 font-medium">Reading quality</legend>
          {(["Standard", "Thorough"] as const).map((mode) => (
            <label key={mode} className="flex cursor-pointer items-start gap-2.5 py-1">
              <input
                className="mt-0.5 size-4 shrink-0"
                type="radio"
                name="quality"
                checked={thorough === (mode === "Thorough")}
                onChange={() => setThorough(mode === "Thorough")}
              />
              <span>
                <span className="font-medium">{mode}</span>
                <span className="block text-[13px] text-ed-ink-2">
                  {mode === "Standard"
                    ? "Best for typed documents, about 10 seconds"
                    : "Reads scans, handwriting, equations and complex tables, about 30 seconds"}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      </div>
    </Dialog>
  );
}
