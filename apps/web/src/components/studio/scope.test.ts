import { expect, it } from "vitest";
import type { SourceRetrieval } from "@paperforge/shared";
import { chooseScope, documentScope, locationLabel, selectionLabel } from "./scope";

const ids = Array.from({ length: 100 }, () => crypto.randomUUID());
const documentId = crypto.randomUUID();
const detail: SourceRetrieval = {
  source: {
    id: documentId,
    fileName: "Transport.pdf",
    format: "pdf",
    status: "partial",
    warnings: [],
    segments: ids.map((id, i) => ({
      id,
      text: "Teaching point " + i,
      locator: { kind: "pdf-page", pageNumber: 1 + Math.floor(i / 10) },
    })),
  },
  readiness: {
    state: "needs-check",
    reasons: [
      {
        code: "missing",
        severity: "gap",
        message: "Some text is missing.",
        location: { unit: "page", numbers: [2, 3, 7] },
      },
      {
        code: "order",
        severity: "note",
        message: "Reading order could vary.",
        location: { unit: "page", numbers: [1] },
      },
    ],
  },
  overview: {
    origin: "structural",
    summary: "Travel",
    topics: ["Roads"],
    sections: ["Walking", "Rail"].map((title, i) => ({
      title,
      keyConcepts: ["Concept " + i],
      characterCount: 800,
      segmentIds: ids.slice(i * 50, i * 50 + 50),
    })),
  },
};

it("sends whole documents as a single reference and restricts gap confirmation to selected pages", () => {
  const doc = documentScope(detail);
  const all = chooseScope([doc], {});
  expect(all.references).toEqual([{ documentId }]);
  expect(all.documents[0]?.gaps).toEqual(["Pages 2 to 3, 7"]);
  const subset = chooseScope([doc], { [documentId]: ids.slice(0, 50) });
  expect(subset.documents[0]?.gaps).toEqual(["Pages 2 to 3"]);
  expect(selectionLabel(doc, subset.documents[0]!.selected)).toBe("1 of 2 sections");
  expect(subset.references).toEqual(
    ids.slice(0, 50).map((segmentId) => ({ documentId, segmentId })),
  );
  expect(chooseScope([doc], { [documentId]: ids.slice(0, 10) }).documents[0]?.gaps).toEqual([]);
  expect(doc.sections[1]?.concepts).toEqual([]);
  const annotated = documentScope({ ...detail, overview: { ...detail.overview!, origin: "ai" } });
  expect(annotated.sections[1]?.concepts).toEqual(["Concept 1"]);
  expect(doc.sections[1]?.search).toContain("concept 1");
  expect(doc.sections[1]?.search).toContain("teaching point 95");
  expect(doc.sections[0]?.search).not.toContain("teaching point 95");
});
it("never asks for confirmation of a ready source or widens stale state", () => {
  const doc = documentScope({
    ...detail,
    readiness: { state: "ready", reasons: detail.readiness!.reasons.slice(1) },
  });
  expect(chooseScope([doc], {}).documents[0]?.gaps).toEqual([]);
  const old = [ids[0]!.toUpperCase(), crypto.randomUUID()];
  const restored = chooseScope([doc], { [documentId]: old });
  expect(restored.problem).toBeTruthy();
  expect(restored.references).toEqual(old.map((segmentId) => ({ documentId, segmentId })));
});
it("merges repeated and consecutive citations without covering gaps", () => {
  expect(locationLabel("Page", [13, 12, 12, 15, 19, 18])).toBe("Pages 12 to 13, 15, 18 to 19");
  expect(locationLabel("Slide", [9, 9])).toBe("Slide 9");
});

it("counts pages and slides across partially chosen sections, and names Word sections", () => {
  const selected = new Set(ids.slice(10, 90));
  const doc = documentScope(detail);
  expect(selectionLabel(doc, selected)).toBe("8 of 10 pages");
  expect(selectionLabel({ ...doc, unit: "Slide" }, selected)).toBe("8 of 10 slides");
  expect(selectionLabel({ ...doc, unit: "Paragraph" }, selected)).toBe("Parts of 2 sections");
});
