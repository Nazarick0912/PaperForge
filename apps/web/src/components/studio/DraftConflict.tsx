import type { Doc } from "../../lib/workspace";
import { Button } from "./Controls";

export function DraftConflict({
  saved,
  draft,
  onDiscard,
  onKeep,
}: {
  saved: Doc;
  draft: Doc;
  onDiscard: () => void;
  onKeep: () => void;
}) {
  return (
    <section className="mx-auto my-12 max-w-xl px-5 text-ed-ink">
      <h1 className="text-2xl font-semibold">
        This {saved.kind === "slides" ? "deck" : saved.kind} changed since your draft.
      </h1>
      <p className="mt-3 text-ed-ink-2">Choose which version to edit before saving or exporting.</p>
      <div className="mt-6 space-y-6 rounded-xl border border-ed-line bg-ed-surface p-5">
        <div>
          <h2 className="font-semibold wrap-anywhere">Saved version / {saved.title}</h2>
          <p className="my-2 text-sm text-ed-ink-2">
            {saved.updatedAt && "Saved " + new Date(saved.updatedAt).toLocaleString() + ". "}This
            discards your local edits and pending rewrites.
          </p>
          <Button onClick={onDiscard}>Use saved version</Button>
        </div>
        <div className="border-t border-ed-line pt-5">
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
