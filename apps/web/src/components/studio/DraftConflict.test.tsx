import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { newQuiz } from "../../lib/workspace";
import { DraftConflict } from "./DraftConflict";

it.each([1, 2])("compares changed cited excerpts without exposing IDs (%i)", (count) => {
  const saved = newQuiz();
  const documentId = crypto.randomUUID();
  saved.questions[0]!.sourceReferences = [{ documentId, segmentId: crypto.randomUUID() }];
  const draft = structuredClone(saved);
  draft.questions[0]!.sourceReferences = Array.from({ length: count }, () => ({
    documentId,
    segmentId: crypto.randomUUID(),
  }));
  render(
    <DraftConflict
      saved={saved}
      draft={draft}
      onKeep={vi.fn()}
      onBack={vi.fn()}
      onDiscard={vi.fn()}
    />,
  );
  const changes = screen.getByRole("region", { name: "Changes" });
  expect(changes).toHaveTextContent("Question 1 / Sources");
  expect(changes).toHaveTextContent("1 excerpt");
  expect(changes).toHaveTextContent(count === 1 ? /cited excerpts differ/i : /2 excerpts/);
  expect(changes).not.toHaveTextContent(/\w{8}-\w{4}-/);
});
