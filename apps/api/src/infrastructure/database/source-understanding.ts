import type { DatabaseSync } from "node:sqlite";
import {
  SourceDocumentSchema,
  SourceDocumentFormatSchema,
  SourceOverviewSchema,
  SourceReadinessSchema,
  SourceContentSummarySchema,
  SourceSegmentEvidenceKindSchema,
  type SourceDocument,
  type SourceList,
  type SourceOverview,
} from "@paperforge/shared";
import { z } from "zod";
import {
  buildSourceUnderstanding,
  topicWords,
} from "../../services/documents/understanding/builder.js";
import { owned } from "./ownership.js";

const builderVersion = 9;
const sourceMetadata = z.object({
  format: SourceDocumentFormatSchema,
  fileName: z.string().optional().catch(undefined),
});

function insertOverview(
  database: DatabaseSync,
  id: string,
  version: number,
  listing: Omit<SourceList["sources"][number], "id">,
  overview: SourceOverview,
) {
  database
    .prepare(
      "INSERT INTO source_understanding(source_id,builder_version,listing,overview) VALUES(?,?,?,?)",
    )
    .run(
      id,
      version,
      JSON.stringify(listing),
      JSON.stringify(SourceOverviewSchema.parse(overview)),
    );
}

function sourceListing(
  document: SourceDocument,
  { readiness, contentSummary }: ReturnType<typeof buildSourceUnderstanding>,
) {
  return {
    fileName: document.fileName,
    format: document.format,
    status: document.status,
    segmentCount: document.segments.length,
    warningCount: document.warnings.length,
    retainedVisualCount: document.ingestion?.visualAssets.length ?? 0,
    unresolvedVisualCount: document.ingestion?.unresolvedVisuals.length ?? 0,
    generationEligible: readiness.state !== "unusable",
    readiness,
    contentSummary,
  };
}

export function indexSource(database: DatabaseSync, document: SourceDocument) {
  const built = buildSourceUnderstanding(document);
  const { passages, overview } = built;
  insertOverview(database, document.id, builderVersion, sourceListing(document, built), overview);
  const insert = database.prepare(
    "INSERT INTO source_passages(source_id,ordinal,section_index,provenance,body,heading,topics) VALUES(?,?,?,?,?,?,?)",
  );
  passages.forEach(({ text, sectionIndex, ...provenance }, ordinal) => {
    const section = overview.sections[sectionIndex]!;
    insert.run(
      document.id,
      ordinal,
      sectionIndex,
      JSON.stringify(provenance),
      text,
      section.title,
      section.keyConcepts.join(" "),
    );
  });
}

// Called inside the migration transaction, before owner-scoped repositories are opened.
export function rebuildUnderstanding(database: DatabaseSync) {
  const missing = database
    .prepare(
      "SELECT id,builder_version FROM source_documents LEFT JOIN source_understanding ON source_id=id WHERE builder_version IS NOT ?",
    )
    .all(builderVersion);
  if (!missing.length) return;
  const remove = database.prepare("DELETE FROM source_understanding WHERE source_id=?");
  const read = database.prepare(
    "SELECT CASE WHEN json_valid(payload) THEN payload END AS payload FROM source_documents WHERE id=?",
  );
  const refresh = database.prepare(
    "UPDATE source_understanding SET listing=?,builder_version=? WHERE source_id=?",
  );
  for (const { id, builder_version: version } of missing) {
    if (typeof id !== "string") continue;
    const key = z.uuidv4().safeParse(id);
    const payload = key.success ? read.get(key.data)?.payload : undefined;
    let raw: unknown;
    try {
      if (typeof payload === "string") raw = JSON.parse(payload);
    } catch {
      remove.run(id);
      continue;
    }
    const parsed = SourceDocumentSchema.safeParse(raw);
    if (parsed.success && parsed.data.id.toLowerCase() === id.toLowerCase()) {
      if (version === 8) {
        const listing = sourceListing(parsed.data, buildSourceUnderstanding(parsed.data));
        refresh.run(JSON.stringify(listing), builderVersion, id);
      } else {
        remove.run(id);
        indexSource(database, parsed.data);
      }
      continue;
    }
    remove.run(id);
    if (!key.success) continue;
    // Keep a recognizable source visible, but never index or cite its unvalidated text.
    const metadata = sourceMetadata.safeParse(raw);
    if (!metadata.success) continue;
    const message = "This saved source could not be read. Upload it again.";
    insertOverview(
      database,
      key.data,
      0,
      {
        ...metadata.data,
        status: "unusable",
        segmentCount: 0,
        warningCount: 0,
        retainedVisualCount: 0,
        unresolvedVisualCount: 0,
        generationEligible: false,
        readiness: { state: "unusable", reasons: [{ code: "invalid", severity: "gap", message }] },
      },
      { origin: "structural", summary: message, topics: [], sections: [] },
    );
  }
}

const details = z.object({
  readiness: SourceReadinessSchema,
  contentSummary: SourceContentSummarySchema.optional(),
});
const section = SourceOverviewSchema.shape.sections.element;
const provenanceSchema = z.strictObject({
  kinds: z.array(SourceSegmentEvidenceKindSchema).min(1),
  origin: z.enum(["ai", "native", "mixed"]),
  segmentIds: section.shape.segmentIds.max(24),
  location: section.shape.location,
});
const passageRow = z.strictObject({
  sourceId: z.uuidv4(),
  ordinal: z.int().nonnegative(),
  sectionIndex: z.int().nonnegative(),
  score: z.number(),
  text: z.string(),
  provenance: z.string(),
});

export function sourceUnderstandingRepository(database: DatabaseSync) {
  const read = database.prepare(`
    SELECT listing,overview FROM source_understanding JOIN source_documents ON id=source_id
    WHERE source_id=? AND ${owned}
  `);
  return {
    understanding(id: string) {
      const row = read.get(id);
      if (!row) return;
      return {
        ...details.parse(JSON.parse(z.string().parse(row.listing))),
        overview: SourceOverviewSchema.parse(JSON.parse(z.string().parse(row.overview))),
      };
    },

    rankPassages(
      sourceIds: readonly string[],
      query: string,
      scoped?: readonly { sourceId: string; ordinal: number; text: string }[],
    ) {
      const match = topicWords(query)
        .map((word) => '"' + word + '"')
        .join(" OR ");
      if (query.trim() && !match) return [];
      // A partial selection needs common BM25 statistics over just the admitted text.
      const index = scoped ? "selected_fts" : "source_fts";
      if (scoped) database.exec("CREATE VIRTUAL TABLE temp.selected_fts USING fts5(body)");
      try {
        if (scoped)
          database
            .prepare(
              `
                INSERT INTO selected_fts(rowid, body)
                SELECT p.id, json_extract(j.value, '$.text') FROM json_each(?) j
                JOIN source_passages p ON p.source_id=json_extract(j.value, '$.sourceId')
                  AND p.ordinal=json_extract(j.value, '$.ordinal')
                JOIN source_documents d ON d.id=p.source_id WHERE ${owned}
              `,
            )
            .run(JSON.stringify(scoped));
        const rows = database
          .prepare(
            `
              SELECT p.source_id AS sourceId, p.ordinal, p.section_index AS sectionIndex, ${scoped ? "selected_fts" : "p"}.body AS text,
                p.provenance,${match ? `bm25(${index},1,3,0.5)` : "0"} AS score
              FROM source_passages p JOIN source_documents d ON d.id=p.source_id
              ${match || scoped ? `JOIN ${index} ON ${index}.rowid=p.id` : ""}
              WHERE ${owned} AND p.source_id IN (SELECT value FROM json_each(?))
              ${match ? `AND ${index} MATCH ?` : ""}
              ORDER BY score, p.source_id, p.ordinal
            `,
          )
          .all(JSON.stringify(sourceIds), ...(match ? [match] : []));
        return rows.map((row) => {
          const { provenance, ...passage } = passageRow.parse(row);
          return { ...passage, ...provenanceSchema.parse(JSON.parse(provenance)) };
        });
      } finally {
        if (scoped) database.exec("DROP TABLE temp.selected_fts");
      }
    },

    saveDigest(id: string, original: SourceOverview, overview: SourceOverview) {
      database.exec("BEGIN IMMEDIATE");
      try {
        const result = database
          .prepare(
            `
          UPDATE source_understanding SET overview=? WHERE source_id=? AND overview=?
          AND source_id IN (SELECT id FROM source_documents WHERE ${owned})
        `,
          )
          .run(JSON.stringify(overview), id, JSON.stringify(original));
        if (result.changes) {
          const update = database.prepare(
            "UPDATE source_passages SET heading=?,topics=? WHERE source_id=? AND section_index=?",
          );
          overview.sections.forEach(({ title, keyConcepts }, i) =>
            update.run(title, keyConcepts.join(" "), id, i),
          );
        }
        database.exec("COMMIT");
      } catch (error) {
        if (database.isTransaction) database.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
