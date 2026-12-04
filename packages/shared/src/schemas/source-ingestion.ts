import { z } from "zod";
import { UuidV4Schema, nonWhitespaceString, normalizeUuid } from "./source-primitives.js";

/**
 * Current schema version for optional `SourceDocument.ingestion` metadata (PF42-D01).
 */
export const SOURCE_INGESTION_SCHEMA_VERSION = 1 as const;

/**
 * Bounded contract-level limits for structured tables to prevent unbounded
 * `rowCount * columnCount` allocations or quadratic traversal on adversarial payloads.
 */
export const MAX_SOURCE_TABLE_ROWS = 500;
export const MAX_SOURCE_TABLE_COLUMNS = 100;
export const MAX_SOURCE_TABLE_GRID_SLOTS = 10_000;

const PositiveCountSchema = z
  .int("Value must be a safe integer")
  .positive("Value must be a positive safe integer");

const NonNegativeIndexSchema = z
  .int("Index must be a safe integer")
  .nonnegative("Index must be a non-negative safe integer");

const MOCK_IDENTIFIER_PATTERN = /(?:^|[^a-z0-9])mock(?:$|[^a-z0-9])/i;
const MIME_TYPE_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const LOWERCASE_SHA256_PATTERN = /^[0-9a-f]{64}$/;

function nonMockIdentifierString(fieldLabel: string) {
  return nonWhitespaceString(`${fieldLabel} must contain non-whitespace text`).refine(
    (value) => !MOCK_IDENTIFIER_PATTERN.test(value),
    `${fieldLabel} must identify a genuine extraction provider or model, not a mock substitute`,
  );
}

function addDuplicateUuidIssues(
  ids: readonly string[] | undefined,
  basePath: Array<string | number>,
  label: string,
  ctx: z.RefinementCtx,
): void {
  if (ids === undefined) {
    return;
  }

  const seen = new Set<string>();
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index];
    if (id === undefined) {
      continue;
    }
    const normalized = normalizeUuid(id);
    if (seen.has(normalized)) {
      ctx.addIssue({
        code: "custom",
        path: [...basePath, index],
        message: `Duplicate ${label} "${id}" is not allowed`,
      });
    } else {
      seen.add(normalized);
    }
  }
}

// --- Extraction Origin, AI Provenance, Uncertainty, & Optional Interpretation ---

/**
 * Extraction origin for structured source evidence (PF42-D05 excludes a "mock" origin).
 */
export const SourceExtractionOriginSchema = z.enum(["native", "ai"]);

export type SourceExtractionOrigin = z.infer<typeof SourceExtractionOriginSchema>;

/**
 * Provider-independent AI extraction provenance describing the extraction process
 * without credentials, raw provider payloads, or billing state.
 */
export const SourceAiExtractionProvenanceSchema = z.strictObject({
  provider: nonMockIdentifierString("AI extraction provider"),
  model: nonMockIdentifierString("AI extraction model"),
  promptVersion: nonWhitespaceString("Prompt version must contain non-whitespace text").optional(),
  responseSchemaVersion: nonWhitespaceString(
    "Response schema version must contain non-whitespace text",
  ).optional(),
});

export type SourceAiExtractionProvenance = z.infer<typeof SourceAiExtractionProvenanceSchema>;

export const SourceUncertaintyLevelSchema = z.enum(["low", "medium", "high"]);

export type SourceUncertaintyLevel = z.infer<typeof SourceUncertaintyLevelSchema>;

export const SourceEvidenceUncertaintySchema = z.strictObject({
  level: SourceUncertaintyLevelSchema,
  notes: z
    .array(nonWhitespaceString("Uncertainty note must contain non-whitespace text"))
    .min(1, "Uncertainty must include at least one non-empty note"),
});

export type SourceEvidenceUncertainty = z.infer<typeof SourceEvidenceUncertaintySchema>;

/**
 * Optional interpretive commentary kept explicitly separate from factual observations
 * and excluded from default deterministic text projection and `SourceContext`.
 */
export const SourceOptionalInterpretationSchema = z.strictObject({
  summary: nonWhitespaceString("Interpretation summary must contain non-whitespace text"),
  notes: z
    .array(nonWhitespaceString("Interpretation note must contain non-whitespace text"))
    .min(1, "Interpretation notes must contain at least one entry when provided")
    .optional(),
});

export type SourceOptionalInterpretation = z.infer<typeof SourceOptionalInterpretationSchema>;

// --- Detailed Source Provenance ---

const NormalizedCoordinateSchema = z
  .number()
  .finite("Normalized coordinate must be a finite number")
  .min(0, "Normalized coordinate must be >= 0")
  .max(1, "Normalized coordinate must be <= 1");

/**
 * Normalized displayed-page or displayed-slide bounding box using top-left origin
 * satisfying `0 <= x0 < x1 <= 1` and `0 <= y0 < y1 <= 1`.
 */
export const SourceNormalizedBoundingBoxSchema = z
  .strictObject({
    x0: NormalizedCoordinateSchema,
    y0: NormalizedCoordinateSchema,
    x1: NormalizedCoordinateSchema,
    y1: NormalizedCoordinateSchema,
  })
  .superRefine((box, ctx) => {
    if (!(box.x0 < box.x1)) {
      ctx.addIssue({
        code: "custom",
        path: ["x1"],
        message: "Normalized bounding box must satisfy 0 <= x0 < x1 <= 1",
      });
    }
    if (!(box.y0 < box.y1)) {
      ctx.addIssue({
        code: "custom",
        path: ["y1"],
        message: "Normalized bounding box must satisfy 0 <= y0 < y1 <= 1",
      });
    }
  });

export type SourceNormalizedBoundingBox = z.infer<typeof SourceNormalizedBoundingBoxSchema>;

export const SourcePdfProvenanceSchema = z
  .strictObject({
    kind: z.literal("pdf"),
    pageNumber: PositiveCountSchema,
    granularity: z.enum(["page", "region"]),
    regionId: nonWhitespaceString("PDF regionId must contain non-whitespace text").optional(),
    bounds: SourceNormalizedBoundingBoxSchema.optional(),
  })
  .superRefine((provenance, ctx) => {
    if (provenance.granularity === "page") {
      if (provenance.bounds !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["bounds"],
          message: 'PDF provenance with granularity "page" must not declare region bounds',
        });
      }
      if (provenance.regionId !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["regionId"],
          message: 'PDF provenance with granularity "page" must not declare regionId',
        });
      }
    } else if (provenance.bounds === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["bounds"],
        message: 'PDF provenance with granularity "region" requires normalized bounds',
      });
    }
  });

export type SourcePdfProvenance = z.infer<typeof SourcePdfProvenanceSchema>;

export const SourceDocxSectionSchema = z.enum([
  "body",
  "header",
  "footer",
  "footnote",
  "endnote",
  "comment",
  "textbox",
  "other",
]);

export type SourceDocxSection = z.infer<typeof SourceDocxSectionSchema>;

/**
 * Structural DOCX provenance without invented physical pagination or page geometry.
 * `paragraphNumber`, when present, refers exclusively to a reliably established one-based
 * top-level `body` paragraph index and is forbidden outside `section: "body"`.
 */
export const SourceDocxProvenanceSchema = z
  .strictObject({
    kind: z.literal("docx"),
    granularity: z.literal("structural-element"),
    section: SourceDocxSectionSchema,
    elementId: nonWhitespaceString("DOCX elementId must contain non-whitespace text"),
    paragraphNumber: PositiveCountSchema.optional(),
    structuralOrder: PositiveCountSchema.optional(),
    sourcePart: nonWhitespaceString("DOCX sourcePart must contain non-whitespace text").optional(),
    relationshipId: nonWhitespaceString(
      "DOCX relationshipId must contain non-whitespace text",
    ).optional(),
  })
  .superRefine((provenance, ctx) => {
    if (provenance.section !== "body" && provenance.paragraphNumber !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["paragraphNumber"],
        message: `DOCX paragraphNumber represents a top-level body paragraph index and is not allowed on section "${provenance.section}"`,
      });
    }
  });

export type SourceDocxProvenance = z.infer<typeof SourceDocxProvenanceSchema>;

/**
 * Presentation-order PPTX provenance (`slideNumber` is actual 1-based presentation sequence,
 * never derived from `slideN.xml` filenames).
 */
export const SourcePptxProvenanceSchema = z
  .strictObject({
    kind: z.literal("pptx"),
    slideNumber: PositiveCountSchema,
    granularity: z.enum(["slide", "region", "structural-element"]),
    shapeId: nonWhitespaceString("PPTX shapeId must contain non-whitespace text").optional(),
    shapeName: nonWhitespaceString("PPTX shapeName must contain non-whitespace text").optional(),
    sourcePart: nonWhitespaceString("PPTX sourcePart must contain non-whitespace text").optional(),
    relationshipId: nonWhitespaceString(
      "PPTX relationshipId must contain non-whitespace text",
    ).optional(),
    bounds: SourceNormalizedBoundingBoxSchema.optional(),
  })
  .superRefine((provenance, ctx) => {
    if (provenance.granularity === "slide") {
      if (provenance.bounds !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["bounds"],
          message: 'PPTX provenance with granularity "slide" must not declare slide-region bounds',
        });
      }
      if (provenance.shapeId !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["shapeId"],
          message: 'PPTX provenance with granularity "slide" must not declare shapeId',
        });
      }
      if (provenance.shapeName !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["shapeName"],
          message: 'PPTX provenance with granularity "slide" must not declare shapeName',
        });
      }
      return;
    }

    if (provenance.granularity === "structural-element") {
      if (provenance.bounds !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["bounds"],
          message:
            'PPTX provenance with granularity "structural-element" must not declare slide-region bounds',
        });
      }
      if (provenance.shapeId === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["shapeId"],
          message: 'PPTX provenance with granularity "structural-element" requires shapeId',
        });
      }
      return;
    }

    // granularity === "region"
    if (provenance.bounds === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["bounds"],
        message:
          'PPTX provenance with granularity "region" requires normalized slide-region bounds',
      });
    }
  });

export type SourcePptxProvenance = z.infer<typeof SourcePptxProvenanceSchema>;

export const SourceDetailedProvenanceSchema = z.discriminatedUnion("kind", [
  SourcePdfProvenanceSchema,
  SourceDocxProvenanceSchema,
  SourcePptxProvenanceSchema,
]);

export type SourceDetailedProvenance = z.infer<typeof SourceDetailedProvenanceSchema>;

// --- Visual Asset Descriptors ---

export const SourceVisualAssetKindSchema = z.enum([
  "embedded-original",
  "rendered-region",
  "rendered-page",
  "derived-image",
]);

export type SourceVisualAssetKind = z.infer<typeof SourceVisualAssetKindSchema>;

export const SourceVisualAssetDerivationSchema = z.strictObject({
  assetId: UuidV4Schema,
  transformation: nonWhitespaceString(
    "Asset derivation transformation must contain non-whitespace text",
  ),
});

export type SourceVisualAssetDerivation = z.infer<typeof SourceVisualAssetDerivationSchema>;

const VisualAssetMimeTypeSchema = z
  .string()
  .regex(MIME_TYPE_PATTERN, "MIME type must be a valid type/subtype token without parameters");

const VisualAssetSha256Schema = z
  .string()
  .regex(LOWERCASE_SHA256_PATTERN, "SHA-256 hash must be a 64-character lowercase hex string");

const visualAssetCommonFields = {
  id: UuidV4Schema,
  mimeType: VisualAssetMimeTypeSchema,
  sha256: VisualAssetSha256Schema,
  byteLength: PositiveCountSchema,
  widthPx: PositiveCountSchema.optional(),
  heightPx: PositiveCountSchema.optional(),
  provenance: SourceDetailedProvenanceSchema,
} as const;

function enforceDimensionPairing(
  asset: { widthPx?: number | undefined; heightPx?: number | undefined },
  ctx: z.RefinementCtx,
): void {
  const hasWidth = asset.widthPx !== undefined;
  const hasHeight = asset.heightPx !== undefined;
  if (hasWidth !== hasHeight) {
    ctx.addIssue({
      code: "custom",
      path: [hasWidth ? "heightPx" : "widthPx"],
      message:
        "Visual asset widthPx and heightPx must be supplied together when dimensions are known",
    });
  }
}

const EmbeddedOriginalVisualAssetSchema = z
  .strictObject({
    ...visualAssetCommonFields,
    kind: z.literal("embedded-original"),
  })
  .superRefine((asset, ctx) => {
    enforceDimensionPairing(asset, ctx);
  });

const RenderedPageVisualAssetSchema = z
  .strictObject({
    ...visualAssetCommonFields,
    kind: z.literal("rendered-page"),
  })
  .superRefine((asset, ctx) => {
    enforceDimensionPairing(asset, ctx);
    const validPageProvenance =
      (asset.provenance.kind === "pdf" && asset.provenance.granularity === "page") ||
      (asset.provenance.kind === "pptx" && asset.provenance.granularity === "slide");
    if (!validPageProvenance) {
      ctx.addIssue({
        code: "custom",
        path: ["provenance"],
        message: 'Visual asset kind "rendered-page" requires PDF "page" or PPTX "slide" provenance',
      });
    }
  });

const RenderedRegionVisualAssetSchema = z
  .strictObject({
    ...visualAssetCommonFields,
    kind: z.literal("rendered-region"),
    derivedFrom: SourceVisualAssetDerivationSchema.optional(),
  })
  .superRefine((asset, ctx) => {
    enforceDimensionPairing(asset, ctx);
    const validRegionProvenance =
      (asset.provenance.kind === "pdf" || asset.provenance.kind === "pptx") &&
      asset.provenance.granularity === "region";
    if (!validRegionProvenance) {
      ctx.addIssue({
        code: "custom",
        path: ["provenance"],
        message:
          'Visual asset kind "rendered-region" requires PDF or PPTX provenance with granularity "region"',
      });
    }
    if (
      asset.derivedFrom !== undefined &&
      normalizeUuid(asset.derivedFrom.assetId) === normalizeUuid(asset.id)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["derivedFrom", "assetId"],
        message: `Visual asset "${asset.id}" cannot be derived from itself`,
      });
    }
  });

const DerivedImageVisualAssetSchema = z
  .strictObject({
    ...visualAssetCommonFields,
    kind: z.literal("derived-image"),
    derivedFrom: SourceVisualAssetDerivationSchema,
  })
  .superRefine((asset, ctx) => {
    enforceDimensionPairing(asset, ctx);
    if (normalizeUuid(asset.derivedFrom.assetId) === normalizeUuid(asset.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["derivedFrom", "assetId"],
        message: `Visual asset "${asset.id}" cannot be derived from itself`,
      });
    }
  });

/**
 * Provider-independent descriptor for original embedded media, rendered pages/regions,
 * and derived image transformations. Never stores raw bytes, Base64, paths, or storage keys.
 */
export const SourceVisualAssetSchema = z.discriminatedUnion("kind", [
  EmbeddedOriginalVisualAssetSchema,
  RenderedPageVisualAssetSchema,
  RenderedRegionVisualAssetSchema,
  DerivedImageVisualAssetSchema,
]);

export type SourceVisualAsset = z.infer<typeof SourceVisualAssetSchema>;

// --- Structured Table Contract (PF42-D03) ---

export const SourceTableCellRoleSchema = z.enum(["header", "data"]);

export type SourceTableCellRole = z.infer<typeof SourceTableCellRoleSchema>;

export const SourceTableCellContentSchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("text"),
    text: nonWhitespaceString(
      'Table cell with state "text" must contain non-whitespace text (use state "empty" for blank cells)',
    ),
  }),
  z.strictObject({
    state: z.literal("empty"),
  }),
  z.strictObject({
    state: z.literal("unreadable"),
  }),
]);

export type SourceTableCellContent = z.infer<typeof SourceTableCellContentSchema>;

export const SourceTableCellSchema = z.strictObject({
  row: PositiveCountSchema,
  column: PositiveCountSchema,
  rowSpan: PositiveCountSchema,
  columnSpan: PositiveCountSchema,
  role: SourceTableCellRoleSchema,
  content: SourceTableCellContentSchema,
});

export type SourceTableCell = z.infer<typeof SourceTableCellSchema>;

/**
 * Structured rectangular table using one-based cell anchors, positive spans, and explicit
 * cell-content states (`"text"`, `"empty"`, `"unreadable"`). Enforces complete non-overlapping
 * grid coverage under bounded memory limits.
 */
export const SourceTableSchema = z
  .strictObject({
    rowCount: PositiveCountSchema,
    columnCount: PositiveCountSchema,
    cells: z.array(SourceTableCellSchema).min(1, "SourceTable must contain at least one cell"),
    caption: nonWhitespaceString("Table caption must contain non-whitespace text").optional(),
  })
  .superRefine((table, ctx) => {
    let exceedsBounds = false;

    if (table.rowCount > MAX_SOURCE_TABLE_ROWS) {
      ctx.addIssue({
        code: "custom",
        path: ["rowCount"],
        message: `Table rowCount (${table.rowCount}) exceeds the contract limit of ${MAX_SOURCE_TABLE_ROWS}`,
      });
      exceedsBounds = true;
    }

    if (table.columnCount > MAX_SOURCE_TABLE_COLUMNS) {
      ctx.addIssue({
        code: "custom",
        path: ["columnCount"],
        message: `Table columnCount (${table.columnCount}) exceeds the contract limit of ${MAX_SOURCE_TABLE_COLUMNS}`,
      });
      exceedsBounds = true;
    }

    const totalSlotsBigInt = BigInt(table.rowCount) * BigInt(table.columnCount);
    if (totalSlotsBigInt > BigInt(MAX_SOURCE_TABLE_GRID_SLOTS)) {
      ctx.addIssue({
        code: "custom",
        path: ["rowCount"],
        message: `Table grid size (${table.rowCount}x${table.columnCount}) exceeds the contract limit of ${MAX_SOURCE_TABLE_GRID_SLOTS} grid slots`,
      });
      exceedsBounds = true;
    }

    if (table.cells.length > MAX_SOURCE_TABLE_GRID_SLOTS) {
      ctx.addIssue({
        code: "custom",
        path: ["cells"],
        message: `Table cell count (${table.cells.length}) exceeds the contract limit of ${MAX_SOURCE_TABLE_GRID_SLOTS}`,
      });
      exceedsBounds = true;
    }

    // Stop before grid-slot allocation when dimensions exceed bounded contract limits.
    if (exceedsBounds) {
      return;
    }

    const totalSlots = Number(totalSlotsBigInt);
    const occupied = new Uint8Array(totalSlots);
    const seenAnchors = new Set<number>();
    let coveredCount = 0;
    let hasReadableTextCell = false;
    let hasStructuralCellError = false;

    for (let index = 0; index < table.cells.length; index += 1) {
      const cell = table.cells[index];
      if (!cell) {
        continue;
      }

      if (cell.content.state === "text") {
        hasReadableTextCell = true;
      }

      let cellOutOfBounds = false;
      if (cell.row > table.rowCount) {
        ctx.addIssue({
          code: "custom",
          path: ["cells", index, "row"],
          message: `Cell row ${cell.row} exceeds declared rowCount ${table.rowCount}`,
        });
        cellOutOfBounds = true;
      }
      if (cell.column > table.columnCount) {
        ctx.addIssue({
          code: "custom",
          path: ["cells", index, "column"],
          message: `Cell column ${cell.column} exceeds declared columnCount ${table.columnCount}`,
        });
        cellOutOfBounds = true;
      }

      const endRow = BigInt(cell.row) + BigInt(cell.rowSpan) - 1n;
      const endColumn = BigInt(cell.column) + BigInt(cell.columnSpan) - 1n;
      if (!cellOutOfBounds && endRow > BigInt(table.rowCount)) {
        ctx.addIssue({
          code: "custom",
          path: ["cells", index, "rowSpan"],
          message: `Cell span starting at row ${cell.row} with rowSpan ${cell.rowSpan} extends beyond rowCount ${table.rowCount}`,
        });
        cellOutOfBounds = true;
      }
      if (!cellOutOfBounds && endColumn > BigInt(table.columnCount)) {
        ctx.addIssue({
          code: "custom",
          path: ["cells", index, "columnSpan"],
          message: `Cell span starting at column ${cell.column} with columnSpan ${cell.columnSpan} extends beyond columnCount ${table.columnCount}`,
        });
        cellOutOfBounds = true;
      }

      if (cellOutOfBounds) {
        hasStructuralCellError = true;
        continue;
      }

      const anchorKey = (cell.row - 1) * table.columnCount + (cell.column - 1);
      if (seenAnchors.has(anchorKey)) {
        ctx.addIssue({
          code: "custom",
          path: ["cells", index],
          message: `Duplicate table cell anchor at row ${cell.row}, column ${cell.column}`,
        });
        hasStructuralCellError = true;
        continue;
      }
      seenAnchors.add(anchorKey);

      let overlapped = false;
      for (let r = cell.row - 1; r < cell.row - 1 + cell.rowSpan; r += 1) {
        const rowOffset = r * table.columnCount;
        for (let c = cell.column - 1; c < cell.column - 1 + cell.columnSpan; c += 1) {
          const slotIndex = rowOffset + c;
          if (occupied[slotIndex] !== 0) {
            overlapped = true;
          } else {
            occupied[slotIndex] = 1;
            coveredCount += 1;
          }
        }
      }

      if (overlapped) {
        ctx.addIssue({
          code: "custom",
          path: ["cells", index],
          message: `Table cell at row ${cell.row}, column ${cell.column} (${cell.rowSpan}x${cell.columnSpan}) overlaps another cell`,
        });
        hasStructuralCellError = true;
      }
    }

    if (!hasStructuralCellError && coveredCount !== totalSlots) {
      ctx.addIssue({
        code: "custom",
        path: ["cells"],
        message: `Table cells cover ${coveredCount} of ${totalSlots} declared grid coordinates; omitted cells must be represented explicitly`,
      });
    }

    if (!hasReadableTextCell) {
      ctx.addIssue({
        code: "custom",
        path: ["cells"],
        message:
          'SourceTable must contain at least one cell with state "text"; completely blank or unreadable tables cannot be represented as readable table evidence',
      });
    }
  });

export type SourceTable = z.infer<typeof SourceTableSchema>;

// --- Mathematical Expression Contract ---

export const SourceNativeMathFormatSchema = z.enum(["omml", "mathml", "asciimath", "other"]);

export type SourceNativeMathFormat = z.infer<typeof SourceNativeMathFormatSchema>;

export const SourceNativeMathRepresentationSchema = z.strictObject({
  format: SourceNativeMathFormatSchema,
  source: nonWhitespaceString("Native math source must contain non-whitespace text"),
});

export type SourceNativeMathRepresentation = z.infer<typeof SourceNativeMathRepresentationSchema>;

export const SourceEquationLatexDerivationSchema = z.enum(["native", "inferred", "normalized"]);

export type SourceEquationLatexDerivation = z.infer<typeof SourceEquationLatexDerivationSchema>;

export const SourceEquationLatexSchema = z.strictObject({
  source: nonWhitespaceString("LaTeX source must contain non-whitespace text"),
  derivation: SourceEquationLatexDerivationSchema,
});

export type SourceEquationLatex = z.infer<typeof SourceEquationLatexSchema>;

export const SourceEquationSchema = z
  .strictObject({
    displayText: nonWhitespaceString(
      "Equation displayText must contain non-whitespace text",
    ).optional(),
    latex: SourceEquationLatexSchema.optional(),
    nativeRepresentation: SourceNativeMathRepresentationSchema.optional(),
    isApproximate: z.boolean().optional(),
  })
  .superRefine((equation, ctx) => {
    if (
      equation.displayText === undefined &&
      equation.latex === undefined &&
      equation.nativeRepresentation === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        path: [],
        message:
          "SourceEquation requires at least one representation (displayText, latex, or nativeRepresentation)",
      });
    }
  });

export type SourceEquation = z.infer<typeof SourceEquationSchema>;

// --- Figure / Diagram Observation Contract ---

export const SourceFigureComponentSchema = z.strictObject({
  id: nonWhitespaceString("Figure component id must contain non-whitespace text"),
  label: nonWhitespaceString("Figure component label must contain non-whitespace text"),
  kind: nonWhitespaceString("Figure component kind must contain non-whitespace text").optional(),
  approximateValue: nonWhitespaceString(
    "Figure component approximateValue must contain non-whitespace text",
  ).optional(),
});

export type SourceFigureComponent = z.infer<typeof SourceFigureComponentSchema>;

export const SourceFigureRelationshipDirectionSchema = z.enum([
  "directed",
  "undirected",
  "unknown",
]);

export type SourceFigureRelationshipDirection = z.infer<
  typeof SourceFigureRelationshipDirectionSchema
>;

export const SourceFigureRelationshipSchema = z.strictObject({
  fromComponentId: nonWhitespaceString(
    "Figure relationship fromComponentId must contain non-whitespace text",
  ),
  toComponentId: nonWhitespaceString(
    "Figure relationship toComponentId must contain non-whitespace text",
  ),
  direction: SourceFigureRelationshipDirectionSchema,
  label: nonWhitespaceString(
    "Figure relationship label must contain non-whitespace text",
  ).optional(),
  isApproximate: z.boolean().optional(),
});

export type SourceFigureRelationship = z.infer<typeof SourceFigureRelationshipSchema>;

export const SourceFigureObservationSchema = z
  .strictObject({
    caption: nonWhitespaceString("Figure caption must contain non-whitespace text").optional(),
    visibleLabels: z.array(
      nonWhitespaceString("Figure visible label must contain non-whitespace text"),
    ),
    components: z.array(SourceFigureComponentSchema),
    relationships: z.array(SourceFigureRelationshipSchema),
    unreadableElements: z
      .array(nonWhitespaceString("Unreadable element note must contain non-whitespace text"))
      .min(1, "unreadableElements must contain at least one entry when provided")
      .optional(),
  })
  .superRefine((figure, ctx) => {
    const componentIds = new Set<string>();
    for (let index = 0; index < figure.components.length; index += 1) {
      const component = figure.components[index];
      if (!component) {
        continue;
      }
      if (componentIds.has(component.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["components", index, "id"],
          message: `Duplicate figure component id "${component.id}" is not allowed within a figure observation`,
        });
      } else {
        componentIds.add(component.id);
      }
    }

    for (let index = 0; index < figure.relationships.length; index += 1) {
      const relationship = figure.relationships[index];
      if (!relationship) {
        continue;
      }
      if (!componentIds.has(relationship.fromComponentId)) {
        ctx.addIssue({
          code: "custom",
          path: ["relationships", index, "fromComponentId"],
          message: `Figure relationship endpoint "${relationship.fromComponentId}" does not match any component in the same figure observation`,
        });
      }
      if (!componentIds.has(relationship.toComponentId)) {
        ctx.addIssue({
          code: "custom",
          path: ["relationships", index, "toComponentId"],
          message: `Figure relationship endpoint "${relationship.toComponentId}" does not match any component in the same figure observation`,
        });
      }
    }

    const hasObservableContent =
      figure.caption !== undefined ||
      figure.visibleLabels.length > 0 ||
      figure.components.length > 0 ||
      figure.relationships.length > 0;
    if (!hasObservableContent) {
      ctx.addIssue({
        code: "custom",
        path: [],
        message:
          "SourceFigureObservation must include at least one observed caption, visible label, component, or relationship",
      });
    }
  });

export type SourceFigureObservation = z.infer<typeof SourceFigureObservationSchema>;

// --- Chart Observation Contract ---

export const SourceChartTypeSchema = z.enum([
  "bar",
  "line",
  "scatter",
  "pie",
  "area",
  "histogram",
  "box",
  "other",
]);

export type SourceChartType = z.infer<typeof SourceChartTypeSchema>;

export const SourceChartAxisSchema = z.strictObject({
  label: nonWhitespaceString("Chart axis label must contain non-whitespace text").optional(),
  unit: nonWhitespaceString("Chart axis unit must contain non-whitespace text").optional(),
  ticks: z
    .array(nonWhitespaceString("Chart axis tick label must contain non-whitespace text"))
    .min(1, "Chart axis ticks must contain at least one entry when provided")
    .optional(),
  scaleAvailable: z.boolean(),
});

export type SourceChartAxis = z.infer<typeof SourceChartAxisSchema>;

export const SourceChartDataPointSchema = z.discriminatedUnion("precision", [
  z.strictObject({
    precision: z.literal("exact"),
    category: nonWhitespaceString("Chart data point category must contain non-whitespace text"),
    series: nonWhitespaceString(
      "Chart data point series must contain non-whitespace text",
    ).optional(),
    valueText: nonWhitespaceString("Exact chart valueText must contain non-whitespace text"),
    unit: nonWhitespaceString("Chart data point unit must contain non-whitespace text").optional(),
  }),
  z.strictObject({
    precision: z.literal("approximate"),
    category: nonWhitespaceString("Chart data point category must contain non-whitespace text"),
    series: nonWhitespaceString(
      "Chart data point series must contain non-whitespace text",
    ).optional(),
    estimate: nonWhitespaceString("Approximate chart estimate must contain non-whitespace text"),
    basis: nonWhitespaceString("Approximate chart value must qualify its visual estimation basis"),
  }),
]);

export type SourceChartDataPoint = z.infer<typeof SourceChartDataPointSchema>;

export const SourceChartObservationSchema = z
  .strictObject({
    chartType: SourceChartTypeSchema,
    title: nonWhitespaceString("Chart title must contain non-whitespace text").optional(),
    xAxis: SourceChartAxisSchema.optional(),
    yAxis: SourceChartAxisSchema.optional(),
    categories: z
      .array(nonWhitespaceString("Chart category label must contain non-whitespace text"))
      .min(1, "Chart categories must contain at least one entry when provided")
      .optional(),
    seriesLabels: z
      .array(nonWhitespaceString("Chart series label must contain non-whitespace text"))
      .min(1, "Chart seriesLabels must contain at least one entry when provided")
      .optional(),
    observedValues: z.array(SourceChartDataPointSchema),
    trends: z
      .array(nonWhitespaceString("Chart trend must contain non-whitespace text"))
      .min(1, "Chart trends must contain at least one entry when provided")
      .optional(),
  })
  .superRefine((chart, ctx) => {
    const hasObservableContent =
      chart.title !== undefined ||
      chart.xAxis?.label !== undefined ||
      chart.xAxis?.ticks !== undefined ||
      chart.yAxis?.label !== undefined ||
      chart.yAxis?.ticks !== undefined ||
      chart.categories !== undefined ||
      chart.seriesLabels !== undefined ||
      chart.observedValues.length > 0 ||
      chart.trends !== undefined;

    if (!hasObservableContent) {
      ctx.addIssue({
        code: "custom",
        path: [],
        message:
          "SourceChartObservation must include at least one observable title, axis label/tick, category, series label, observed value, or trend",
      });
    }
  });

export type SourceChartObservation = z.infer<typeof SourceChartObservationSchema>;

// --- Segment Evidence Discriminated Union (PF42-D02) ---

export const SourceSegmentEvidenceKindSchema = z.enum([
  "text",
  "table",
  "equation",
  "figure",
  "chart",
]);

export type SourceSegmentEvidenceKind = z.infer<typeof SourceSegmentEvidenceKindSchema>;

const segmentEvidenceCommonFields = {
  segmentId: UuidV4Schema,
  origin: SourceExtractionOriginSchema,
  aiProvenance: SourceAiExtractionProvenanceSchema.optional(),
  provenance: SourceDetailedProvenanceSchema,
  visualAssetIds: z
    .array(UuidV4Schema)
    .min(1, "visualAssetIds must contain at least one UUID when provided")
    .optional(),
  uncertainty: SourceEvidenceUncertaintySchema.optional(),
  limitations: z
    .array(nonWhitespaceString("Limitation must contain non-whitespace text"))
    .min(1, "limitations must contain at least one entry when provided")
    .optional(),
  interpretation: SourceOptionalInterpretationSchema.optional(),
} as const;

function enforceCommonEvidenceOriginRules(
  evidence: {
    origin: SourceExtractionOrigin;
    aiProvenance?: SourceAiExtractionProvenance | undefined;
    visualAssetIds?: readonly string[] | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  addDuplicateUuidIssues(evidence.visualAssetIds, ["visualAssetIds"], "visualAssetId", ctx);

  if (evidence.origin === "native") {
    if (evidence.aiProvenance !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["aiProvenance"],
        message: 'Native evidence (origin "native") must not include aiProvenance',
      });
    }
    return;
  }

  // origin === "ai"
  if (evidence.aiProvenance === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["aiProvenance"],
      message: 'AI-derived evidence (origin "ai") requires aiProvenance',
    });
  }
  if (evidence.visualAssetIds === undefined || evidence.visualAssetIds.length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["visualAssetIds"],
      message: 'AI-derived multimodal evidence (origin "ai") requires at least one visualAssetId',
    });
  }
}

const AUXILIARY_ONLY_DOCX_SECTIONS = new Set<SourceDocxSection>([
  "header",
  "footer",
  "footnote",
  "endnote",
  "comment",
]);

function enforceSegmentEvidenceRules(
  evidence: {
    origin: SourceExtractionOrigin;
    aiProvenance?: SourceAiExtractionProvenance | undefined;
    provenance: SourceDetailedProvenance;
    visualAssetIds?: readonly string[] | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  enforceCommonEvidenceOriginRules(evidence, ctx);
  if (
    evidence.provenance.kind === "docx" &&
    AUXILIARY_ONLY_DOCX_SECTIONS.has(evidence.provenance.section)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["provenance", "section"],
      message: `DOCX section "${evidence.provenance.section}" represents auxiliary content and cannot back a canonical segment evidence record`,
    });
  }
}

export const SourceTextSegmentEvidenceSchema = z
  .strictObject({
    ...segmentEvidenceCommonFields,
    kind: z.literal("text"),
    recoveredText: nonWhitespaceString(
      "AI-recovered text must contain non-whitespace content",
    ).optional(),
  })
  .superRefine((evidence, ctx) => {
    enforceSegmentEvidenceRules(evidence, ctx);
    if (evidence.origin === "native" && evidence.recoveredText !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["recoveredText"],
        message:
          "Native text evidence must not duplicate text in recoveredText; canonical segment.text is authoritative",
      });
    }
    if (evidence.origin === "ai" && evidence.recoveredText === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["recoveredText"],
        message: "AI-recovered text evidence requires recoveredText",
      });
    }
  });

export type SourceTextSegmentEvidence = z.infer<typeof SourceTextSegmentEvidenceSchema>;

export const SourceTableSegmentEvidenceSchema = z
  .strictObject({
    ...segmentEvidenceCommonFields,
    kind: z.literal("table"),
    table: SourceTableSchema,
  })
  .superRefine((evidence, ctx) => {
    enforceSegmentEvidenceRules(evidence, ctx);
  });

export type SourceTableSegmentEvidence = z.infer<typeof SourceTableSegmentEvidenceSchema>;

export const SourceEquationSegmentEvidenceSchema = z
  .strictObject({
    ...segmentEvidenceCommonFields,
    kind: z.literal("equation"),
    equation: SourceEquationSchema,
  })
  .superRefine((evidence, ctx) => {
    enforceSegmentEvidenceRules(evidence, ctx);
    if (evidence.origin === "native" && evidence.equation.latex?.derivation === "inferred") {
      ctx.addIssue({
        code: "custom",
        path: ["equation", "latex", "derivation"],
        message:
          'Native equation evidence cannot declare AI-inferred LaTeX derivation ("inferred")',
      });
    }
    if (evidence.origin === "ai") {
      if (evidence.equation.latex?.derivation === "native") {
        ctx.addIssue({
          code: "custom",
          path: ["equation", "latex", "derivation"],
          message: 'AI-derived equation evidence cannot declare "native" LaTeX derivation',
        });
      }
      if (evidence.equation.nativeRepresentation !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["equation", "nativeRepresentation"],
          message: "AI-derived equation evidence cannot declare a nativeRepresentation payload",
        });
      }
    }
  });

export type SourceEquationSegmentEvidence = z.infer<typeof SourceEquationSegmentEvidenceSchema>;

export const SourceFigureSegmentEvidenceSchema = z
  .strictObject({
    ...segmentEvidenceCommonFields,
    kind: z.literal("figure"),
    figure: SourceFigureObservationSchema,
  })
  .superRefine((evidence, ctx) => {
    enforceSegmentEvidenceRules(evidence, ctx);
  });

export type SourceFigureSegmentEvidence = z.infer<typeof SourceFigureSegmentEvidenceSchema>;

export const SourceChartSegmentEvidenceSchema = z
  .strictObject({
    ...segmentEvidenceCommonFields,
    kind: z.literal("chart"),
    chart: SourceChartObservationSchema,
  })
  .superRefine((evidence, ctx) => {
    enforceSegmentEvidenceRules(evidence, ctx);
  });

export type SourceChartSegmentEvidence = z.infer<typeof SourceChartSegmentEvidenceSchema>;

export const SourceSegmentEvidenceSchema = z.discriminatedUnion("kind", [
  SourceTextSegmentEvidenceSchema,
  SourceTableSegmentEvidenceSchema,
  SourceEquationSegmentEvidenceSchema,
  SourceFigureSegmentEvidenceSchema,
  SourceChartSegmentEvidenceSchema,
]);

export type SourceSegmentEvidence = z.infer<typeof SourceSegmentEvidenceSchema>;

// --- Auxiliary Document Content ---

export const SourceAuxiliaryContentKindSchema = z.enum([
  "header",
  "footer",
  "footnote",
  "endnote",
  "comment",
  "speaker-notes",
  "other",
]);

export type SourceAuxiliaryContentKind = z.infer<typeof SourceAuxiliaryContentKindSchema>;

export const SourceAuxiliaryContentSchema = z
  .strictObject({
    id: UuidV4Schema,
    kind: SourceAuxiliaryContentKindSchema,
    text: nonWhitespaceString("Auxiliary content text must contain non-whitespace content"),
    origin: SourceExtractionOriginSchema,
    aiProvenance: SourceAiExtractionProvenanceSchema.optional(),
    provenance: SourceDetailedProvenanceSchema,
    visualAssetIds: z
      .array(UuidV4Schema)
      .min(1, "visualAssetIds must contain at least one UUID when provided")
      .optional(),
    uncertainty: SourceEvidenceUncertaintySchema.optional(),
    limitations: z
      .array(nonWhitespaceString("Auxiliary limitation must contain non-whitespace text"))
      .min(1, "limitations must contain at least one entry when provided")
      .optional(),
  })
  .superRefine((auxiliary, ctx) => {
    enforceCommonEvidenceOriginRules(auxiliary, ctx);
  });

export type SourceAuxiliaryContent = z.infer<typeof SourceAuxiliaryContentSchema>;

// --- Unresolved Meaningful Visual Content ---

export const UnresolvedSourceVisualReasonCodeSchema = z.enum([
  "VISUAL_PROCESSING_DISABLED",
  "EXTERNAL_PROCESSING_UNAUTHORIZED",
  "UNSUPPORTED_VISUAL_STRUCTURE",
  "UNSUPPORTED_MEDIA_FORMAT",
  "UNREADABLE_SOURCE",
  "PROVIDER_UNAVAILABLE",
  "INVALID_EXTRACTION_RESULT",
  "PROCESSING_LIMIT_EXCEEDED",
  "OTHER_LIMITATION",
]);

export type UnresolvedSourceVisualReasonCode = z.infer<
  typeof UnresolvedSourceVisualReasonCodeSchema
>;

export const UnresolvedSourceVisualSchema = z
  .strictObject({
    id: UuidV4Schema,
    reasonCode: UnresolvedSourceVisualReasonCodeSchema,
    explanation: nonWhitespaceString(
      "Unresolved visual explanation must contain non-whitespace text",
    ),
    provenance: SourceDetailedProvenanceSchema,
    visualAssetIds: z
      .array(UuidV4Schema)
      .min(1, "visualAssetIds must contain at least one UUID when provided")
      .optional(),
    limitations: z
      .array(nonWhitespaceString("Unresolved visual limitation must contain non-whitespace text"))
      .min(1, "limitations must contain at least one entry when provided")
      .optional(),
    warningIndex: NonNegativeIndexSchema,
  })
  .superRefine((unresolved, ctx) => {
    addDuplicateUuidIssues(unresolved.visualAssetIds, ["visualAssetIds"], "visualAssetId", ctx);
  });

export type UnresolvedSourceVisual = z.infer<typeof UnresolvedSourceVisualSchema>;

// --- Top-Level Optional Ingestion Extension (PF42-D01) ---

export const SourceIngestionDetailsSchema = z.strictObject({
  version: z.literal(SOURCE_INGESTION_SCHEMA_VERSION),
  segmentEvidence: z.array(SourceSegmentEvidenceSchema),
  visualAssets: z.array(SourceVisualAssetSchema),
  auxiliaryContent: z.array(SourceAuxiliaryContentSchema),
  unresolvedVisuals: z.array(UnresolvedSourceVisualSchema),
});

export type SourceIngestionDetails = z.infer<typeof SourceIngestionDetailsSchema>;
