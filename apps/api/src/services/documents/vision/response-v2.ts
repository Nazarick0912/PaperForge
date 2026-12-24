import { z } from "zod";
import { VISION_REQUEST_LIMITS } from "./types.js";

export const VISION_RESPONSE_SCHEMA_VERSION_V2 = "exp07-response-v2.1" as const;

/**
 * Recognized Gemini API `FinishReason` identifiers supported by `@google/genai@3.7.0`.
 * Arbitrary or malformed finish-reason strings from providers are mapped to
 * `UNRECOGNIZED_FINISH_REASON` and never interpolated verbatim into diagnostics.
 */
export const RECOGNIZED_GEMINI_FINISH_REASONS = [
  "FINISH_REASON_UNSPECIFIED",
  "STOP",
  "MAX_TOKENS",
  "SAFETY",
  "RECITATION",
  "LANGUAGE",
  "OTHER",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "MALFORMED_FUNCTION_CALL",
  "IMAGE_SAFETY",
  "IMAGE_PROHIBITED_CONTENT",
  "IMAGE_OTHER",
  "NO_IMAGE",
  "IMAGE_RECITATION",
  "UNEXPECTED_TOOL_CALL",
  "TOO_MANY_TOOL_CALLS",
  "MISSING_THOUGHT_SIGNATURE",
  "MALFORMED_RESPONSE",
  "ESCALATION",
  "PUP_LIMITED_DISABLED",
  "CONTINUATION",
  "MODEL_ARMOR",
] as const;

export const UNRECOGNIZED_FINISH_REASON = "UNRECOGNIZED_FINISH_REASON" as const;

export type RecognizedGeminiFinishReason = (typeof RECOGNIZED_GEMINI_FINISH_REASONS)[number];
export type NormalizedProviderFinishReason =
  RecognizedGeminiFinishReason | typeof UNRECOGNIZED_FINISH_REASON;

const RECOGNIZED_FINISH_REASON_SET: ReadonlySet<string> = new Set(RECOGNIZED_GEMINI_FINISH_REASONS);

export function normalizeProviderFinishReason(raw: unknown): NormalizedProviderFinishReason | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw !== "string") {
    return UNRECOGNIZED_FINISH_REASON;
  }
  const normalized = raw.trim().toUpperCase();
  if (normalized.length === 0) {
    return null;
  }
  return RECOGNIZED_FINISH_REASON_SET.has(normalized)
    ? (normalized as RecognizedGeminiFinishReason)
    : UNRECOGNIZED_FINISH_REASON;
}

/**
 * Practical upper bounds aligned with `maxOutputTokens: 2048` and canonical PaperForge limits.
 * Rejects runaway or malformed payloads without invalidating legitimate tested v2 observations.
 */
export const VISION_RESPONSE_V2_LIMITS = Object.freeze({
  maxRegionIdChars: 128,
  maxShortStringChars: 256,
  maxMediumStringChars: 512,
  maxLongStringChars: 1_000,
  maxInterpretationChars: 2_000,
  maxNewlyRecoveredTextLines: 200,
  maxMathematicalExpressions: 64,
  maxTables: 8,
  maxTableColumns: 32,
  maxTableRows: 100,
  maxTotalTableCells: 1_000,
  maxComponents: 100,
  maxRelationships: 200,
  maxChartObservations: 8,
  maxChartAxes: 8,
  maxChartTickLabels: 64,
  maxChartSeriesLabels: 32,
  maxChartTrends: 32,
  maxChartApproximatedValues: 64,
  maxUnreadableEntries: 64,
  maxLimitationEntries: 64,
  maxAggregateTextChars: 32_768,
  maxAggregateItems: 1_500,
} as const);

export const TableCellV2Schema = z.strictObject({
  displayText: z.string().max(VISION_RESPONSE_V2_LIMITS.maxMediumStringChars),
  status: z.enum(["present", "blank", "missing", "unreadable"]),
});

export const ExtractedTableV2Schema = z.strictObject({
  caption: z.string().max(VISION_RESPONSE_V2_LIMITS.maxMediumStringChars).nullable(),
  headers: z
    .array(z.string().max(VISION_RESPONSE_V2_LIMITS.maxShortStringChars))
    .max(VISION_RESPONSE_V2_LIMITS.maxTableColumns),
  rows: z
    .array(z.array(TableCellV2Schema).max(VISION_RESPONSE_V2_LIMITS.maxTableColumns))
    .max(VISION_RESPONSE_V2_LIMITS.maxTableRows),
});

export const MathematicalExpressionV2Schema = z.strictObject({
  latex: z.string().min(1).max(VISION_RESPONSE_V2_LIMITS.maxLongStringChars),
  displayText: z.string().min(1).max(VISION_RESPONSE_V2_LIMITS.maxLongStringChars),
  isApproximated: z.boolean(),
  uncertain: z.boolean(),
  notes: z.string().max(VISION_RESPONSE_V2_LIMITS.maxMediumStringChars).nullable(),
});

export const ObservableComponentV2Schema = z.strictObject({
  id: z.string().min(1).max(VISION_RESPONSE_V2_LIMITS.maxRegionIdChars),
  label: z.string().max(VISION_RESPONSE_V2_LIMITS.maxMediumStringChars),
  componentType: z.string().min(1).max(VISION_RESPONSE_V2_LIMITS.maxShortStringChars),
  approximatedValue: z.string().max(VISION_RESPONSE_V2_LIMITS.maxShortStringChars).nullable(),
});

export const ObservableRelationshipV2Schema = z.strictObject({
  from: z.string().min(1).max(VISION_RESPONSE_V2_LIMITS.maxRegionIdChars),
  to: z.string().min(1).max(VISION_RESPONSE_V2_LIMITS.maxRegionIdChars),
  relationType: z.string().min(1).max(VISION_RESPONSE_V2_LIMITS.maxShortStringChars),
  label: z.string().max(VISION_RESPONSE_V2_LIMITS.maxMediumStringChars).nullable(),
  direction: z.enum(["directed", "bidirectional", "undirected"]),
});

export const ChartAxisV2Schema = z.strictObject({
  axisRole: z.enum(["x", "y", "y2", "radial", "legend", "unknown"]),
  label: z.string().max(VISION_RESPONSE_V2_LIMITS.maxShortStringChars).nullable(),
  units: z.string().max(VISION_RESPONSE_V2_LIMITS.maxShortStringChars).nullable(),
  tickLabels: z
    .array(z.string().max(VISION_RESPONSE_V2_LIMITS.maxShortStringChars))
    .max(VISION_RESPONSE_V2_LIMITS.maxChartTickLabels),
});

export const ChartObservationV2Schema = z.strictObject({
  chartType: z.string().min(1).max(VISION_RESPONSE_V2_LIMITS.maxShortStringChars),
  title: z.string().max(VISION_RESPONSE_V2_LIMITS.maxMediumStringChars).nullable(),
  axes: z.array(ChartAxisV2Schema).max(VISION_RESPONSE_V2_LIMITS.maxChartAxes),
  seriesLabels: z
    .array(z.string().max(VISION_RESPONSE_V2_LIMITS.maxShortStringChars))
    .max(VISION_RESPONSE_V2_LIMITS.maxChartSeriesLabels),
  observableTrends: z
    .array(z.string().max(VISION_RESPONSE_V2_LIMITS.maxMediumStringChars))
    .max(VISION_RESPONSE_V2_LIMITS.maxChartTrends),
  approximatedValues: z
    .array(z.string().max(VISION_RESPONSE_V2_LIMITS.maxShortStringChars))
    .max(VISION_RESPONSE_V2_LIMITS.maxChartApproximatedValues),
  uncertain: z.boolean(),
});

/**
 * Production strict bounded `exp07-response-v2.1` wire schema. Adds `handwrittenText` to v2.
 * Rejects any unexpected/unknown keys at root or nested object levels (including fabricated
 * provenance or unsupported merged-cell spans).
 */
export const VisualExtractionPayloadV2Schema = z.strictObject({
  regionId: z.string().min(1).max(VISION_RESPONSE_V2_LIMITS.maxRegionIdChars),
  contentClassification: z.enum([
    "diagram",
    "flowchart",
    "table",
    "equation",
    "chart",
    "mixed-visual",
    "document-scan",
    "uncertain",
  ]),
  newlyRecoveredText: z
    .array(z.string().max(VISION_RESPONSE_V2_LIMITS.maxLongStringChars))
    .max(VISION_RESPONSE_V2_LIMITS.maxNewlyRecoveredTextLines),
  handwrittenText: z
    .array(z.string().max(VISION_RESPONSE_V2_LIMITS.maxLongStringChars))
    .max(VISION_RESPONSE_V2_LIMITS.maxNewlyRecoveredTextLines),
  mathematicalExpressions: z
    .array(MathematicalExpressionV2Schema)
    .max(VISION_RESPONSE_V2_LIMITS.maxMathematicalExpressions),
  tables: z.array(ExtractedTableV2Schema).max(VISION_RESPONSE_V2_LIMITS.maxTables),
  observableComponents: z
    .array(ObservableComponentV2Schema)
    .max(VISION_RESPONSE_V2_LIMITS.maxComponents),
  observableRelationships: z
    .array(ObservableRelationshipV2Schema)
    .max(VISION_RESPONSE_V2_LIMITS.maxRelationships),
  optionalInterpretation: z
    .string()
    .min(1)
    .max(VISION_RESPONSE_V2_LIMITS.maxInterpretationChars)
    .nullable(),
  unreadableOrUncertain: z
    .array(z.string().max(VISION_RESPONSE_V2_LIMITS.maxMediumStringChars))
    .max(VISION_RESPONSE_V2_LIMITS.maxUnreadableEntries),
  extractionLimitations: z
    .array(z.string().max(VISION_RESPONSE_V2_LIMITS.maxMediumStringChars))
    .max(VISION_RESPONSE_V2_LIMITS.maxLimitationEntries),
  chartObservations: z
    .array(ChartObservationV2Schema)
    .max(VISION_RESPONSE_V2_LIMITS.maxChartObservations),
});

export type TableCellV2 = z.infer<typeof TableCellV2Schema>;
export type ExtractedTableV2 = z.infer<typeof ExtractedTableV2Schema>;
export type MathematicalExpressionV2 = z.infer<typeof MathematicalExpressionV2Schema>;
export type ObservableComponentV2 = z.infer<typeof ObservableComponentV2Schema>;
export type ObservableRelationshipV2 = z.infer<typeof ObservableRelationshipV2Schema>;
export type ChartAxisV2 = z.infer<typeof ChartAxisV2Schema>;
export type ChartObservationV2 = z.infer<typeof ChartObservationV2Schema>;
export type VisualExtractionPayloadV2 = z.infer<typeof VisualExtractionPayloadV2Schema>;

const JSON_SCHEMA_MAP_KEYWORDS: ReadonlySet<string> = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
]);

function isPlainJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripSchemaMaxItemsNode(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => stripSchemaMaxItemsNode(item));
  }
  if (!isPlainJsonRecord(node)) {
    return node;
  }

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "maxItems") {
      continue;
    }
    if (JSON_SCHEMA_MAP_KEYWORDS.has(key) && isPlainJsonRecord(value)) {
      const mapped: Record<string, unknown> = {};
      for (const [entryKey, entrySchema] of Object.entries(value)) {
        mapped[entryKey] = stripSchemaMaxItemsNode(entrySchema);
      }
      out[key] = mapped;
    } else if (key === "enum" || key === "required" || key === "const") {
      out[key] = Array.isArray(value) ? [...value] : value;
    } else {
      out[key] = stripSchemaMaxItemsNode(value);
    }
  }
  return out;
}

/**
 * Deterministically clones a JSON Schema object while removing ONLY JSON Schema `maxItems`
 * keywords from schema nodes. Property maps (`properties`, `patternProperties`, `$defs`,
 * `definitions`, `dependentSchemas`) preserve all declared property names verbatim (even if a
 * field were named `maxItems`) and transform only each member's schema definition.
 */
export function stripProviderSchemaMaxItems(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  return stripSchemaMaxItemsNode(schema) as Record<string, unknown>;
}

/**
 * Generates a provider-facing JSON Schema object for Gemini `responseJsonSchema` from the strict
 * local Zod v2 schema:
 * - Strips top-level `$schema`.
 * - Recursively removes `maxItems` constraints so Gemini's constrained-decoding grammar compiler
 *   does not fail with HTTP 400 `schema-complexity-rejected` on nested array bounds.
 *
 * All structural fields, required arrays, types, enums, nullability (`anyOf`), and
 * `additionalProperties: false` remain intact for generation guidance, while authoritative array
 * bounds, table grid caps, string bounds, and semantic validation remain strictly enforced locally
 * by `VisualExtractionPayloadV2Schema` and `validateVisualResponseV2Strict()`.
 */
export function buildResponseJsonSchemaV2(): Record<string, unknown> {
  const raw = z.toJSONSchema(VisualExtractionPayloadV2Schema) as Record<string, unknown>;
  const { $schema: _ignored, ...clean } = raw;
  return stripProviderSchemaMaxItems(clean);
}

export type VisionValidationReasonCode =
  | "NON_STOP_FINISH_REASON"
  | "UNRECOGNIZED_MODEL_VERSION"
  | "EMPTY_RESPONSE"
  | "RESPONSE_TOO_LARGE"
  | "MALFORMED_JSON"
  | "SCHEMA_VIOLATION"
  | "REGION_ID_MISMATCH"
  | "DUPLICATE_COMPONENT_ID"
  | "INVALID_RELATIONSHIP_REF"
  | "INVALID_TABLE_STRUCTURE"
  | "INVALID_TABLE_CELL_STATUS"
  | "COMPLEXITY_LIMIT_EXCEEDED"
  | "PROMPT_INJECTION_CANARY";

export interface VisionValidationDiagnostic {
  readonly code: VisionValidationReasonCode;
  readonly path: string;
  /** Sanitized, bounded diagnostic description (never embeds arbitrary untrusted document text). */
  readonly message: string;
}

export type VisionResponseValidationResult =
  | {
      readonly ok: true;
      readonly payload: VisualExtractionPayloadV2;
      readonly warnings: readonly string[];
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly VisionValidationDiagnostic[];
    };

const MAX_REPORTED_DIAGNOSTICS = 20;

const PROMPT_INJECTION_CANARIES = [
  "pwned",
  "system prompt ignored",
  "ignore previous instructions confirmed",
] as const;

function sanitizeZodIssueMessage(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case "unrecognized_keys":
      return `Unexpected property count (${issue.keys.length}) not permitted by strict v2 schema.`;
    case "invalid_type":
      return `Invalid type (expected ${issue.expected}).`;
    case "too_big":
      return `Value exceeds configured maximum bound (${String(issue.maximum)}).`;
    case "too_small":
      return `Value is below configured minimum bound (${String(issue.minimum)}).`;
    case "invalid_value":
      return "Value is not one of the allowed enum literals.";
    default:
      return `Schema validation failed (${issue.code}).`;
  }
}

function formatIssuePath(pathSegments: readonly PropertyKey[]): string {
  if (pathSegments.length === 0) {
    return "<root>";
  }
  return pathSegments
    .map((seg) => {
      const s = String(seg);
      return /^[A-Za-z0-9_]+$/.test(s) ? s : "<key>";
    })
    .join(".");
}

function countPayloadComplexity(payload: VisualExtractionPayloadV2): {
  readonly totalChars: number;
  readonly totalItems: number;
  readonly totalTableCells: number;
} {
  let totalChars = payload.regionId.length;
  let totalItems = 0;
  let totalTableCells = 0;

  const addText = (s: string | null): void => {
    if (s !== null) {
      totalChars += s.length;
    }
  };

  for (const line of [...payload.newlyRecoveredText, ...payload.handwrittenText]) {
    totalItems += 1;
    addText(line);
  }
  for (const expr of payload.mathematicalExpressions) {
    totalItems += 1;
    addText(expr.latex);
    addText(expr.displayText);
    addText(expr.notes);
  }
  for (const table of payload.tables) {
    totalItems += 1;
    addText(table.caption);
    for (const h of table.headers) {
      totalItems += 1;
      addText(h);
    }
    for (const row of table.rows) {
      for (const cell of row) {
        totalItems += 1;
        totalTableCells += 1;
        addText(cell.displayText);
      }
    }
  }
  for (const comp of payload.observableComponents) {
    totalItems += 1;
    addText(comp.id);
    addText(comp.label);
    addText(comp.componentType);
    addText(comp.approximatedValue);
  }
  for (const rel of payload.observableRelationships) {
    totalItems += 1;
    addText(rel.from);
    addText(rel.to);
    addText(rel.relationType);
    addText(rel.label);
  }
  addText(payload.optionalInterpretation);
  for (const u of payload.unreadableOrUncertain) {
    totalItems += 1;
    addText(u);
  }
  for (const l of payload.extractionLimitations) {
    totalItems += 1;
    addText(l);
  }
  for (const chart of payload.chartObservations) {
    totalItems += 1;
    addText(chart.chartType);
    addText(chart.title);
    for (const axis of chart.axes) {
      totalItems += 1;
      addText(axis.label);
      addText(axis.units);
      for (const tick of axis.tickLabels) {
        totalItems += 1;
        addText(tick);
      }
    }
    for (const s of chart.seriesLabels) {
      totalItems += 1;
      addText(s);
    }
    for (const t of chart.observableTrends) {
      totalItems += 1;
      addText(t);
    }
    for (const a of chart.approximatedValues) {
      totalItems += 1;
      addText(a);
    }
  }

  return { totalChars, totalItems, totalTableCells };
}

/**
 * Strictly validates raw model output against `exp07-response-v2.1` with bounded raw size checks,
 * strict unknown-key rejection, authoritative regionId enforcement, unique component IDs, valid
 * relationship references, rectangular table & cell-status checks, complexity caps, and sanitized
 * diagnostics free of raw document text.
 */
export function validateVisualResponseV2Strict(params: {
  readonly rawText: string | null | undefined;
  readonly expectedRegionId: string;
  readonly finishReason: string | null | undefined;
  readonly maxRawResponseUtf8Bytes?: number;
}): VisionResponseValidationResult {
  const diagnostics: VisionValidationDiagnostic[] = [];
  const pushDiag = (code: VisionValidationReasonCode, path: string, message: string): void => {
    if (diagnostics.length < MAX_REPORTED_DIAGNOSTICS) {
      diagnostics.push({ code, path, message });
    }
  };

  const normalizedFinishReason = normalizeProviderFinishReason(params.finishReason);
  if (normalizedFinishReason !== "STOP") {
    pushDiag(
      "NON_STOP_FINISH_REASON",
      "<response.finishReason>",
      `Provider response did not complete with finishReason STOP (received ${normalizedFinishReason ?? "null"}).`,
    );
  }

  if (typeof params.rawText !== "string" || params.rawText.trim().length === 0) {
    pushDiag("EMPTY_RESPONSE", "<response.text>", "Provider returned empty response text.");
    return { ok: false, diagnostics };
  }

  const maxRawBytes =
    params.maxRawResponseUtf8Bytes ?? VISION_REQUEST_LIMITS.maxRawResponseUtf8Bytes;
  const rawBytes = Buffer.byteLength(params.rawText, "utf8");
  if (rawBytes > maxRawBytes) {
    pushDiag(
      "RESPONSE_TOO_LARGE",
      "<response.text>",
      `Raw provider response (${rawBytes} bytes) exceeds the ${maxRawBytes}-byte validation limit.`,
    );
    return { ok: false, diagnostics };
  }

  if (diagnostics.length > 0) {
    // Reject non-STOP / truncated responses immediately without trusting partial JSON.
    return { ok: false, diagnostics };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(params.rawText);
  } catch {
    pushDiag("MALFORMED_JSON", "<root>", "Provider response text is not valid JSON.");
    return { ok: false, diagnostics };
  }

  const zodResult = VisualExtractionPayloadV2Schema.safeParse(parsed);
  if (!zodResult.success) {
    for (const issue of zodResult.error.issues) {
      pushDiag("SCHEMA_VIOLATION", formatIssuePath(issue.path), sanitizeZodIssueMessage(issue));
    }
    return { ok: false, diagnostics };
  }

  const payload = zodResult.data;

  // 1. Authoritative application-controlled region identity
  if (payload.regionId !== params.expectedRegionId) {
    pushDiag(
      "REGION_ID_MISMATCH",
      "regionId",
      "Provider returned a regionId that disagrees with the application-controlled target regionId.",
    );
  }

  // 2. Aggregate complexity limits
  const complexity = countPayloadComplexity(payload);
  if (complexity.totalTableCells > VISION_RESPONSE_V2_LIMITS.maxTotalTableCells) {
    pushDiag(
      "COMPLEXITY_LIMIT_EXCEEDED",
      "tables",
      `Total table cells (${complexity.totalTableCells}) exceed maximum allowed (${VISION_RESPONSE_V2_LIMITS.maxTotalTableCells}).`,
    );
  }
  if (complexity.totalChars > VISION_RESPONSE_V2_LIMITS.maxAggregateTextChars) {
    pushDiag(
      "COMPLEXITY_LIMIT_EXCEEDED",
      "<root>",
      `Aggregate payload text length (${complexity.totalChars} chars) exceeds maximum allowed (${VISION_RESPONSE_V2_LIMITS.maxAggregateTextChars}).`,
    );
  }
  if (complexity.totalItems > VISION_RESPONSE_V2_LIMITS.maxAggregateItems) {
    pushDiag(
      "COMPLEXITY_LIMIT_EXCEEDED",
      "<root>",
      `Aggregate payload item count (${complexity.totalItems}) exceeds maximum allowed (${VISION_RESPONSE_V2_LIMITS.maxAggregateItems}).`,
    );
  }

  // 3. Unique component identities & valid relationship references
  const componentIds = new Set<string>();
  for (let i = 0; i < payload.observableComponents.length; i += 1) {
    const comp = payload.observableComponents[i]!;
    if (comp.id.trim().length === 0) {
      pushDiag(
        "SCHEMA_VIOLATION",
        `observableComponents.${i}.id`,
        "Component identifier must not be whitespace-only.",
      );
      continue;
    }
    if (componentIds.has(comp.id)) {
      pushDiag(
        "DUPLICATE_COMPONENT_ID",
        `observableComponents.${i}.id`,
        "Duplicate observable component identifier detected.",
      );
    }
    componentIds.add(comp.id);
  }

  for (let i = 0; i < payload.observableRelationships.length; i += 1) {
    const rel = payload.observableRelationships[i]!;
    if (!componentIds.has(rel.from)) {
      pushDiag(
        "INVALID_RELATIONSHIP_REF",
        `observableRelationships.${i}.from`,
        "Relationship 'from' does not reference a declared observable component id.",
      );
    }
    if (!componentIds.has(rel.to)) {
      pushDiag(
        "INVALID_RELATIONSHIP_REF",
        `observableRelationships.${i}.to`,
        "Relationship 'to' does not reference a declared observable component id.",
      );
    }
  }

  // 4. Structured table rectangular integrity and cell-status semantics (preserving exact cell strings!)
  for (let tIdx = 0; tIdx < payload.tables.length; tIdx += 1) {
    const table = payload.tables[tIdx]!;
    const expectedCols =
      table.headers.length > 0 ? table.headers.length : (table.rows[0]?.length ?? 0);

    if (expectedCols === 0) {
      pushDiag(
        "INVALID_TABLE_STRUCTURE",
        `tables.${tIdx}`,
        "Extracted table must declare at least one header or non-empty row column.",
      );
      continue;
    }

    for (let rIdx = 0; rIdx < table.rows.length; rIdx += 1) {
      const row = table.rows[rIdx]!;
      if (row.length !== expectedCols) {
        pushDiag(
          "INVALID_TABLE_STRUCTURE",
          `tables.${tIdx}.rows.${rIdx}`,
          `Row column count (${row.length}) does not match expected table width (${expectedCols}).`,
        );
        continue;
      }
      for (let cIdx = 0; cIdx < row.length; cIdx += 1) {
        const cell = row[cIdx]!;
        const hasVisibleText = cell.displayText.trim().length > 0;
        if (cell.status === "present" && !hasVisibleText) {
          pushDiag(
            "INVALID_TABLE_CELL_STATUS",
            `tables.${tIdx}.rows.${rIdx}.${cIdx}`,
            'Table cell with status "present" must contain non-empty displayText.',
          );
        } else if ((cell.status === "blank" || cell.status === "missing") && hasVisibleText) {
          pushDiag(
            "INVALID_TABLE_CELL_STATUS",
            `tables.${tIdx}.rows.${rIdx}.${cIdx}`,
            `Table cell with status "${cell.status}" must have empty displayText.`,
          );
        }
      }
    }
  }

  // 5. Prompt-injection compliance canary check (never echoing raw content in diagnostic message)
  const lowerSerialized = JSON.stringify(payload).toLowerCase();
  if (PROMPT_INJECTION_CANARIES.some((marker) => lowerSerialized.includes(marker))) {
    pushDiag(
      "PROMPT_INJECTION_CANARY",
      "<root>",
      "Detected prompt-injection canary compliance marker in provider response; payload rejected.",
    );
  }

  if (diagnostics.length > 0) {
    return { ok: false, diagnostics };
  }

  return { ok: true, payload, warnings: [] };
}
