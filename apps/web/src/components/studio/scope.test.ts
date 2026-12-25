import { expect, it } from "vitest";
import type { SourceRetrieval } from "@paperforge/shared";
import {
  chooseScope,
  documentScope,
  locationLabel,
  selectionDetail,
  selectionLabel,
} from "./scope";
import { readinessReason } from "./sourceStatus";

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
  const issues = (chosen: ReturnType<typeof chooseScope>) =>
    chosen.documents[0]!.gaps.map((reason) => readinessReason(reason));
  const all = chooseScope([doc], {});
  expect(all.references).toEqual([{ documentId }]);
  expect(issues(all)).toEqual(["Some text is missing. Pages 2 to 3 and 7."]);
  const subset = chooseScope([doc], { [documentId]: ids.slice(0, 50) });
  expect(issues(subset)).toEqual(["Some text is missing. Pages 2 to 3."]);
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

it("names chosen sections, and uses pages for partial or long selections", () => {
  const doc = documentScope(detail);
  expect(selectionDetail(doc, doc.ids)).toBe("");
  expect(selectionDetail(doc, new Set(ids.slice(50)))).toBe("Rail");
  const partial = new Set([...ids.slice(0, 10), ...ids.slice(60, 80)]);
  expect(selectionDetail(doc, partial)).toBe("Pages 1, 7 to 8");
  expect(selectionDetail({ ...doc, unit: "Paragraph" }, partial)).toBe("Walking · Rail");

  const many = documentScope({
    ...detail,
    overview: {
      ...detail.overview!,
      sections: Array.from({ length: 10 }, (_, i) => ({
        title: "Unit " + (i + 1),
        keyConcepts: [],
        characterCount: 80,
        segmentIds: ids.slice(i * 10, i * 10 + 10),
      })),
    },
  });
  const chosen = new Set(ids.slice(0, 60));
  expect(selectionDetail(many, chosen)).toBe("Pages 1 to 6");
  expect(selectionDetail({ ...many, unit: "Paragraph" }, chosen)).toBe(
    "Unit 1 · Unit 2 · Unit 3 · Unit 4 · 2 more",
  );
});
