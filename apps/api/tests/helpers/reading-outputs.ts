import { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";
import type { SourceDocument } from "@paperforge/shared";
import { migrate } from "../../src/infrastructure/database/migrations.js";
import { applyCanonicalUpTo } from "./database-migrations.js";
import {
  evidencePassages,
  prepareEvidence,
  resolveInstructionalContext,
} from "../../src/services/ai/evidence.js";
import { buildSourceUnderstanding } from "../../src/services/documents/understanding/builder.js";

export function checkOutputs(document: SourceDocument, term: string, absent: string[] = []) {
  using db = new DatabaseSync(":memory:");
  applyCanonicalUpTo(db, 16);
  db.prepare("INSERT INTO source_documents(id,payload) VALUES(?,?)").run(
    document.id,
    JSON.stringify(document),
  );
  migrate(db);
  const find = db.prepare("SELECT rowid FROM source_fts WHERE source_fts MATCH ?");
  expect(find.all(term)).not.toHaveLength(0);
  const scope = resolveInstructionalContext([{ documentId: document.id }], {
    get: () => ({ document, originalFileKey: null }),
  });
  const packed = evidencePassages(prepareEvidence(scope));
  const text = packed.map((p) => p.text).join("\n");
  expect(text).toContain(term);
  const cited = packed
    .flatMap((p) => p.references)
    .map((ref) => {
      expect(ref.documentId).toBe(document.id);
      const segment = document.segments.find((s) => s.id === ref.segmentId);
      expect(segment).toBeDefined();
      return segment!.text;
    });
  expect(cited.join("\n")).toContain(term);
  const visible = JSON.stringify([
    document.segments,
    document.ingestion!.segmentEvidence,
    document.warnings,
    buildSourceUnderstanding(document),
    packed,
    cited,
  ]).toLowerCase();
  for (const word of absent) {
    expect(find.all(word)).toEqual([]);
    expect(visible).not.toContain(word.toLowerCase());
  }
  return text;
}
