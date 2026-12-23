import { sameValue, type Doc } from "../../lib/workspace";
import { Button, EmptyState } from "./Controls";

export function EditorLoadError({
  label,
  error,
  onBack,
  retry,
}: {
  label: string;
  error?: string | null;
  onBack: () => void;
  retry?: () => void;
}) {
  return (
    <EmptyState
      title={
        retry
          ? "Could not load " + label
          : label.charAt(0).toUpperCase() + label.slice(1) + " not found"
      }
      action={
        <div className="flex gap-2">
          <Button onClick={onBack}>Back</Button>
          {retry && <Button onClick={retry}>Retry</Button>}
        </div>
      }
    >
      {retry && error && (
        <p role="alert" className="wrap-anywhere">
          {error}
        </p>
      )}
    </EmptyState>
  );
}

const names: Record<string, string> = {
  sourceReferences: "Sources",
  questions: "Question",
  items: "Question",
  children: "Part",
  sections: "Section",
  slides: "Slide",
  options: "Choice",
  criteria: "Criterion",
  acceptedAnswers: "Accepted answer",
  marksHundredths: "Marks",
  correctOptionId: "Correct choice",
};

function fields(doc: Doc) {
  const values = new Map<string, string | unknown[]>();
  function visit(value: unknown, path: string) {
    if (Array.isArray(value)) {
      value.forEach((entry, index) => visit(entry, path + " " + (index + 1)));
    } else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        if (
          key === "id" ||
          (key.endsWith("Id") && key !== "correctOptionId") ||
          key === "updatedAt" ||
          key === "createdAt" ||
          child === undefined
        )
          continue;
        const name =
          names[key] ??
          key.replace(/[A-Z]/g, (c) => " " + c.toLowerCase()).replace(/^./, (c) => c.toUpperCase());
        const label = path ? path + " / " + name : name;
        if (key === "sourceReferences" && Array.isArray(child)) values.set(label, child);
        else if (key === "correctOptionId" && "options" in value && Array.isArray(value.options)) {
          const index = value.options.findIndex((option) => option.id === child);
          values.set(label, index === -1 ? "None" : "Choice " + (index + 1));
        } else if (key === "marksHundredths" && typeof child === "number")
          values.set(label, String(child / 100));
        else visit(child, label);
      }
    } else
      values.set(
        path,
        value === ""
          ? "Empty"
          : typeof value === "boolean"
            ? value
              ? "Yes"
              : "No"
            : String(value),
      );
  }
  visit(doc, "");
  return values;
}

function describe(value: string | unknown[] | undefined, other: string | unknown[] | undefined) {
  if (!Array.isArray(value)) return value ?? "Missing";
  const count = value.length === 1 ? "1 excerpt" : value.length + " excerpts";
  return Array.isArray(other) && other.length === value.length
    ? count + " (cited excerpts differ)"
    : count;
}

function Comparison({ saved, draft }: { saved: Doc; draft: Doc }) {
  const before = fields(saved);
  const after = fields(draft);
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
    (key) => !sameValue(before.get(key), after.get(key)),
  );
  return changed.length ? (
    <div
      className="my-5 max-h-[42dvh] overflow-auto rounded-lg border border-ed-line bg-ed-surface text-sm"
      tabIndex={0}
      role="region"
      aria-label="Changes"
    >
      <div className="sticky top-0 grid grid-cols-2 gap-3 bg-ed-sunken p-3 font-semibold">
        <span>Saved version</span>
        <span>Your draft</span>
      </div>
      {changed.map((key) => (
        <div key={key} className="border-t border-ed-line p-3 wrap-anywhere">
          <p className="mb-1 font-medium text-ed-ink-2">{key}</p>
          <div className="grid grid-cols-2 gap-3 whitespace-pre-wrap">
            <span>{describe(before.get(key), after.get(key))}</span>
            <span>{describe(after.get(key), before.get(key))}</span>
          </div>
        </div>
      ))}
    </div>
  ) : (
    <p className="mt-4">No changes to the text or settings.</p>
  );
}

export function DraftConflict({
  saved,
  draft,
  onBack,
  onDiscard,
  onKeep,
}: {
  saved: Doc;
  draft: Doc;
  onBack: () => void;
  onDiscard: () => void;
  onKeep: () => void;
}) {
  return (
    <section className="mx-auto my-4 max-w-3xl px-5 text-ed-ink">
      <Button className="mb-4" onClick={onBack}>
        Back
      </Button>
      <h1 className="text-2xl font-semibold">
        This {saved.kind === "slides" ? "deck" : saved.kind} changed since your draft.
      </h1>
      <p className="mt-3 text-ed-ink-2">Choose which version to edit before saving or exporting.</p>
      <Comparison saved={saved} draft={draft} />
      <div className="mt-6 grid gap-5 rounded-xl border border-ed-line bg-ed-surface p-5 sm:grid-cols-2">
        <div>
          <h2 className="font-semibold wrap-anywhere">Saved version / {saved.title}</h2>
          <p className="my-2 text-sm text-ed-ink-2">
            {saved.updatedAt && "Saved " + new Date(saved.updatedAt).toLocaleString() + ". "}This
            discards your local edits and pending rewrites.
          </p>
          <Button onClick={onDiscard}>Use saved version</Button>
        </div>
        <div className="max-sm:border-t max-sm:border-ed-line max-sm:pt-5">
          <h2 className="font-semibold wrap-anywhere">Your draft / {draft.title || "Untitled"}</h2>
          <p className="my-2 text-sm text-ed-ink-2">
            Your next save will replace the saved version.
          </p>
          <Button variant="primary" onClick={onKeep}>
            Keep my draft
          </Button>
        </div>
      </div>
    </section>
  );
}
