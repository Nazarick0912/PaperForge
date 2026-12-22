import { recogniseSubject, sectionsForUpload, seedSources } from "../data";
import { filenameTitle } from "../documents";
import { addSource, getWorkspace, normaliseCourse, toast, updateSource } from "../store";
import type { Source } from "../types";
import { formats } from "./library";

export const stages = ["Uploading", "Reading pages", "Finding sections", "Picking out figures"];
type FileInfo = Pick<File, "name" | "size">;
export function sizeLabel(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + " KB";
  return Number((bytes / 1024 / 1024).toFixed(1)) + " MB";
}
function formatOf(name: string) {
  return formats.find((ext) => name.toLowerCase().endsWith("." + ext));
}
export function rejection({ name, size }: FileInfo) {
  if (!formatOf(name)) return "Choose a PDF, DOCX or PPTX file.";
  if (size > 50 * 1024 * 1024) return "Choose a file no larger than 50 MB.";
  if (!size) return "This file is empty. Try another copy.";
}
export function sourceFor(file: FileInfo, course: string, kind: Source["kind"]): Source {
  const format = formatOf(file.name);
  if (!format) throw new Error("Unsupported format");
  const title = filenameTitle(file.name.slice(0, -format.length - 1)) || "Untitled document";
  const match = /(?<![\p{L}\p{N}])([A-Z]{2,6} ?\d{3,5}[A-Z]?)(?![\p{L}\p{N}])/u.exec(title);
  const detected = match ? normaliseCourse(match[1]!) : "";
  const subject = recogniseSubject(file.name, course || detected);
  const courseCode =
    course ||
    detected ||
    seedSources.find((source) => source.subject === subject)?.courseCode ||
    "";
  return {
    id: crypto.randomUUID(),
    filename: file.name,
    title,
    format,
    subject,
    courseCode,
    kind,
    ...sectionsForUpload(subject, title),
    sizeLabel: sizeLabel(file.size),
    addedAt: new Date().toISOString(),
    status: "processing",
    statusNote: stages[0],
  };
}

// Contents are prepared synchronously. Only the reading stages are timed, so
// a reload can safely finish any interrupted jobs from the workspace snapshot.
const queue = new Map<string, { open?: () => void }>();
export function continueInBackground(ids: string[], openSource: (id: string) => void) {
  for (const id of ids) {
    const job = queue.get(id);
    if (job) job.open = () => openSource(id);
  }
}
export function finishInterrupted() {
  for (const source of getWorkspace().sources) {
    if (source.status === "processing" && !queue.has(source.id))
      updateSource(source.id, { status: "ready", statusNote: undefined });
  }
}
finishInterrupted();

export function enqueue(source: Source, thorough: boolean) {
  addSource(source);
  const job: { open?: () => void } = {};
  let index = 0;
  const timer = setInterval(
    () => {
      const stage = stages[++index];
      if (!stage) {
        clearInterval(timer);
        queue.delete(source.id);
      }
      if (getWorkspace().sources.some((s) => s.id === source.id && s.status === "processing")) {
        updateSource(
          source.id,
          stage ? { statusNote: stage } : { status: "ready", statusNote: undefined },
        );
        if (!stage && job.open) toast(source.title + " is ready", job.open, "Open source");
      }
    },
    (thorough ? 30000 : 10000) / stages.length,
  );
  queue.set(source.id, job);
}
