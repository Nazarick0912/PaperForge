import { randomUUID } from "node:crypto";
import type { CollectOfficeImage } from "./visual-staging.js";
import path from "node:path";
import {
  SOURCE_INGESTION_SCHEMA_VERSION,
  SourceDocumentSchema,
  SourceEquationSchema,
  projectSourceSegmentText,
  type ExtractionWarning,
  type ExtractionWarningCode,
  type SourceAuxiliaryContent,
  type SourceAuxiliaryContentKind,
  type SourceDocxProvenance,
  type SourceDocxSection,
  type SourceDocument,
  type SourceEquation,
  type SourceEvidenceExtractionLoss,
  type SourceSegment,
  type SourceSegmentEvidence,
  type UnresolvedSourceVisual,
  type UnresolvedSourceVisualReasonCode,
} from "@paperforge/shared";
import {
  DOCX_CONTENT_OMITTED,
  DOCX_HEADING_SUFFIX,
  TABLE_CONTENT_OMITTED,
  TABLE_TOO_DEEP,
} from "../source-markers.js";
import { XMLSerializer, type Element as XmlElement } from "@xmldom/xmldom";
import {
  resolveNativeOfficeLimits,
  type NativeOfficeExtractionLimitOverrides,
  type NativeOfficeExtractionLimits,
} from "./limits.js";
import {
  OoxmlSecurityError,
  OFFICE_RELATIONSHIPS_NAMESPACE,
  WORDPROCESSING_NAMESPACE,
  hasXmlSpacePreserve,
  isOoxmlElement,
  isOfficeImageDecorative,
  isOfficeRelationshipType,
  buildPartRelsPath,
  discoverOoxmlMainDocument,
  getAttrByLocalName,
  getDirectChildElements,
  getElementsByLocalName,
  getPackageEntry,
  inspectEmbeddedImageBytes,
  openBoundedOoxmlPackage,
  parseOoxmlRelationships,
  parseSafeXml,
  type BoundedOoxmlPackage,
  type OoxmlRelationship,
} from "./ooxml-security.js";
import {
  mapOfficeTableToSourceTable,
  type RawOfficeTableCell,
  type RawOfficeTableRow,
} from "./table-mapper.js";

export interface NativeDocxExtractInput {
  readonly fileName: string;
  readonly content: Uint8Array;
}

export interface NativeDocxExtractOptions {
  readonly limits?: NativeOfficeExtractionLimitOverrides;
  readonly signal?: AbortSignal;
  readonly collectImage?: CollectOfficeImage;
}

interface StyleMeta {
  readonly name: string;
  readonly outlineLevel?: number;
}

const MAX_LIST_START = 9999;
const MAX_LVL_TEXT_LENGTH = 32;

interface NumberingLevelInfo {
  readonly numFmt: string;
  readonly lvlText: string;
  readonly start: number;
}

const xmlSerializer = new XMLSerializer();

const OMML_NAMESPACE = "http://schemas.openxmlformats.org/officeDocument/2006/math";
const MC_NAMESPACE = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const WORD_PARAGRAPH_CONTAINERS = new Set([
  "p",
  "r",
  "hyperlink",
  "ins",
  "moveTo",
  "smartTag",
  "sdt",
  "sdtContent",
  "fldSimple",
  "customXml",
]);
const WORD_PARAGRAPH_METADATA = new Set([
  "pPr",
  "rPr",
  "sdtPr",
  "sdtEndPr",
  "delText",
  "instrText",
  "delInstrText",
  "fldChar",
  "bookmarkStart",
  "bookmarkEnd",
  "proofErr",
  "commentRangeStart",
  "commentRangeEnd",
  "commentReference",
  "moveToRangeStart",
  "moveToRangeEnd",
  "moveFromRangeStart",
  "moveFromRangeEnd",
  "customXmlPr",
  "lastRenderedPageBreak",
  "softHyphen",
  "footnoteReference",
  "endnoteReference",
  "permStart",
  "permEnd",
]);
/** A table directly in the body is at depth 1. */
const MAX_TABLE_DEPTH = 5;
const MAX_WORD_WRAPPERS = 64;

type ParagraphPart =
  | { readonly kind: "text"; readonly text: string; readonly preserveSpace: boolean }
  | { readonly kind: "equation"; readonly element: XmlElement };

function isWithdrawnWordRevision(el: XmlElement): boolean {
  return (
    el.namespaceURI === WORDPROCESSING_NAMESPACE &&
    (el.localName === "del" || el.localName === "moveFrom")
  );
}

function getCurrentWordElements(
  root: XmlElement,
  localName: string,
  excludeTextboxes = false,
): XmlElement[] {
  const matches: XmlElement[] = [];
  const pending = [root];
  while (pending.length) {
    const el = pending.pop()!;
    if (isWithdrawnWordRevision(el)) continue;
    if (excludeTextboxes && isOoxmlElement(el, WORDPROCESSING_NAMESPACE, "txbxContent")) continue;
    if (el.localName === localName) matches.push(el);
    for (const child of getDirectChildElements(el).reverse()) pending.push(child);
  }
  return matches;
}

function readWordParagraph(paragraph: XmlElement): {
  readonly parts: readonly ParagraphPart[];
  readonly hasUnsupportedContent: boolean;
  readonly hasOmittedMath: boolean;
  readonly hasOmittedText: boolean;
  readonly hasVisualContent: boolean;
} {
  const parts: ParagraphPart[] = [];
  let runs: string[] = [];
  let preserveSpace = false;
  let hasUnsupportedContent = false;
  let hasOmittedMath = false;
  let hasOmittedText = false;
  let hasVisualContent = false;

  const flushText = (): void => {
    if (runs.length > 0) {
      parts.push({ kind: "text", text: runs.join(""), preserveSpace });
      runs = [];
      preserveSpace = false;
    }
  };

  const walk = (el: XmlElement, depth = 0): void => {
    if (isWithdrawnWordRevision(el)) return;
    if (depth > MAX_WORD_WRAPPERS) {
      hasUnsupportedContent = hasOmittedText = true;
      flushText();
      return;
    }
    const name = el.localName ?? "";
    if (el.namespaceURI === OMML_NAMESPACE && name === "oMath") {
      flushText();
      parts.push({ kind: "equation", element: el });
      return;
    }
    if (el.namespaceURI === MC_NAMESPACE && name === "AlternateContent") {
      const children = getDirectChildElements(el);
      const fallback = children.find(
        (child) => child.namespaceURI === MC_NAMESPACE && child.localName === "Fallback",
      );
      const choice = children.find(
        (child) => child.namespaceURI === MC_NAMESPACE && child.localName === "Choice",
      );
      const hasReadableWordNode = (branch: XmlElement | undefined): boolean =>
        branch !== undefined &&
        (getCurrentWordElements(branch, "t").some(
          (node) => node.namespaceURI === WORDPROCESSING_NAMESPACE,
        ) ||
          getCurrentWordElements(branch, "oMath").some(
            (node) => node.namespaceURI === OMML_NAMESPACE,
          ));
      const branch = hasReadableWordNode(fallback)
        ? fallback
        : hasReadableWordNode(choice)
          ? choice
          : (choice ?? fallback);
      if (branch) {
        for (const child of getDirectChildElements(branch)) {
          walk(child, depth + 1);
        }
        return;
      }
    }
    if (
      (el.namespaceURI === OMML_NAMESPACE && name === "oMathPara") ||
      (el.namespaceURI === WORDPROCESSING_NAMESPACE && WORD_PARAGRAPH_CONTAINERS.has(name))
    ) {
      for (const child of getDirectChildElements(el)) {
        if (!isOoxmlElement(child, OMML_NAMESPACE, "oMathParaPr")) {
          walk(child, depth + 1);
        }
      }
      return;
    }
    if (isOoxmlElement(el, WORDPROCESSING_NAMESPACE, "t")) {
      runs.push(el.textContent ?? "");
      preserveSpace ||= hasXmlSpacePreserve(el);
    } else if (
      el.namespaceURI === WORDPROCESSING_NAMESPACE &&
      (name === "tab" || name === "ptab" || name === "br" || name === "cr")
    ) {
      runs.push(name === "tab" || name === "ptab" ? "\t" : "\n");
    } else if (isOoxmlElement(el, WORDPROCESSING_NAMESPACE, "noBreakHyphen")) {
      runs.push("-");
    } else if (el.namespaceURI !== WORDPROCESSING_NAMESPACE || !WORD_PARAGRAPH_METADATA.has(name)) {
      hasUnsupportedContent = true;
      if (name === "drawing" || name === "pict" || name === "object") {
        hasVisualContent = true;
      } else {
        // Drawings and objects have their own recovery path. Other unsupported
        // runs must not join operands across a missing symbol.
        hasOmittedText = true;
        flushText();
        hasOmittedMath ||= getCurrentWordElements(el, "oMath").some(
          (math) => math.namespaceURI === OMML_NAMESPACE,
        );
      }
    }
  };

  walk(paragraph);
  flushText();
  return { parts, hasUnsupportedContent, hasOmittedMath, hasOmittedText, hasVisualContent };
}

function extractParagraphRunText(paragraph: XmlElement): string {
  return readWordParagraph(paragraph)
    .parts.map((part) =>
      part.kind === "text" ? part.text : serializeOmmlNode(part.element).display,
    )
    .join("")
    .replace(/[ \t]+/g, " ")
    .trim();
}

const SUPPORTED_OMML_PASSTHROUGH_TAGS = new Set([
  "oMath",
  "oMathPara",
  "r",
  "e",
  "num",
  "den",
  "deg",
  "sup",
  "sub",
]);
const OMML_IGNORED_PROPERTY_TAGS = new Set([
  "rPr",
  "fPr",
  "radPr",
  "sSupPr",
  "sSubPr",
  "sSubSupPr",
  "dPr",
  "oMathParaPr",
  "ctrlPr",
  "argPr",
  "mPr",
  "naryPr",
  "eqArrPr",
]);
const OMML_COMPLEX_TAGS = new Set([
  "m",
  "nary",
  "eqArr",
  "limLow",
  "limUpp",
  "acc",
  "bar",
  "box",
  "borderBox",
  "groupChr",
  "phant",
  "sPre",
  "func",
]);

interface SerializedOmml {
  readonly display: string;
  readonly latex: string;
  readonly complex: boolean;
  readonly complexConstructs: readonly string[];
}

function mergeOmmlChildren(children: readonly SerializedOmml[], separator = ""): SerializedOmml {
  const constructs = new Set<string>();
  let complex = false;
  for (const child of children) {
    if (child.complex) {
      complex = true;
    }
    for (const c of child.complexConstructs) {
      constructs.add(c);
    }
  }
  return {
    display: children.map((c) => c.display).join(separator),
    latex: children.map((c) => c.latex).join(separator),
    complex,
    complexConstructs: [...constructs],
  };
}

/**
 * Converts native DOCX OMML (`<m:oMath>`) into readable display text and normalized LaTeX for
 * well-supported algebraic constructs (`t`, `f`, `rad`, `sSup`, `sSub`, `sSubSup`, `d`).
 * Marks complex structures (`m`, `nary`, `eqArr`, `acc`, `limLow`, etc.) explicitly as
 * approximate so callers never present unverified LaTeX as exact equivalence.
 */
function serializeOmmlNode(el: XmlElement): SerializedOmml {
  const ln = el.localName || el.nodeName.split(":").pop() || "";
  if (OMML_IGNORED_PROPERTY_TAGS.has(ln)) {
    return { display: "", latex: "", complex: false, complexConstructs: [] };
  }
  if (ln === "t") {
    const text = el.textContent ?? "";
    return { display: text, latex: text, complex: false, complexConstructs: [] };
  }
  if (ln === "f") {
    const numEl = getDirectChildElements(el, "num")[0];
    const denEl = getDirectChildElements(el, "den")[0];
    const num = numEl
      ? serializeOmmlNode(numEl)
      : { display: "", latex: "", complex: false, complexConstructs: [] };
    const den = denEl
      ? serializeOmmlNode(denEl)
      : { display: "", latex: "", complex: false, complexConstructs: [] };
    const merged = mergeOmmlChildren([num, den]);
    return {
      display: `(${num.display.trim()}) / (${den.display.trim()})`,
      latex: `\\frac{${num.latex.trim()}}{${den.latex.trim()}}`,
      complex: merged.complex,
      complexConstructs: merged.complexConstructs,
    };
  }
  if (ln === "rad") {
    const degEl = getDirectChildElements(el, "deg")[0];
    const eEl = getDirectChildElements(el, "e")[0];
    const deg = degEl
      ? serializeOmmlNode(degEl)
      : { display: "", latex: "", complex: false, complexConstructs: [] };
    const base = eEl
      ? serializeOmmlNode(eEl)
      : { display: "", latex: "", complex: false, complexConstructs: [] };
    const merged = mergeOmmlChildren([deg, base]);
    const degTrim = deg.display.trim();
    return {
      display: degTrim ? `root[${degTrim}](${base.display.trim()})` : `√(${base.display.trim()})`,
      latex: degTrim
        ? `\\sqrt[${deg.latex.trim()}]{${base.latex.trim()}}`
        : `\\sqrt{${base.latex.trim()}}`,
      complex: merged.complex,
      complexConstructs: merged.complexConstructs,
    };
  }
  if (ln === "sSup") {
    const eEl = getDirectChildElements(el, "e")[0];
    const supEl = getDirectChildElements(el, "sup")[0];
    const e = eEl
      ? serializeOmmlNode(eEl)
      : { display: "", latex: "", complex: false, complexConstructs: [] };
    const s = supEl
      ? serializeOmmlNode(supEl)
      : { display: "", latex: "", complex: false, complexConstructs: [] };
    const merged = mergeOmmlChildren([e, s]);
    return {
      display: `${e.display}^${s.display}`,
      latex: `${e.latex}^{${s.latex}}`,
      complex: merged.complex,
      complexConstructs: merged.complexConstructs,
    };
  }
  if (ln === "sSub") {
    const eEl = getDirectChildElements(el, "e")[0];
    const subEl = getDirectChildElements(el, "sub")[0];
    const e = eEl
      ? serializeOmmlNode(eEl)
      : { display: "", latex: "", complex: false, complexConstructs: [] };
    const s = subEl
      ? serializeOmmlNode(subEl)
      : { display: "", latex: "", complex: false, complexConstructs: [] };
    const merged = mergeOmmlChildren([e, s]);
    return {
      display: `${e.display}_${s.display}`,
      latex: `${e.latex}_{${s.latex}}`,
      complex: merged.complex,
      complexConstructs: merged.complexConstructs,
    };
  }
  if (ln === "sSubSup") {
    const eEl = getDirectChildElements(el, "e")[0];
    const subEl = getDirectChildElements(el, "sub")[0];
    const supEl = getDirectChildElements(el, "sup")[0];
    const e = eEl
      ? serializeOmmlNode(eEl)
      : { display: "", latex: "", complex: false, complexConstructs: [] };
    const sub = subEl
      ? serializeOmmlNode(subEl)
      : { display: "", latex: "", complex: false, complexConstructs: [] };
    const sup = supEl
      ? serializeOmmlNode(supEl)
      : { display: "", latex: "", complex: false, complexConstructs: [] };
    const merged = mergeOmmlChildren([e, sub, sup]);
    return {
      display: `${e.display}_${sub.display}^${sup.display}`,
      latex: `${e.latex}_{${sub.latex}}^{${sup.latex}}`,
      complex: merged.complex,
      complexConstructs: merged.complexConstructs,
    };
  }
  if (ln === "d") {
    const dPr = getDirectChildElements(el, "dPr")[0];
    const begChr =
      getAttrByLocalName(getDirectChildElements(dPr ?? null, "begChr")[0] ?? null, "val") ?? "(";
    const endChr =
      getAttrByLocalName(getDirectChildElements(dPr ?? null, "endChr")[0] ?? null, "val") ?? ")";
    const sepChr =
      getAttrByLocalName(getDirectChildElements(dPr ?? null, "sepChr")[0] ?? null, "val") ?? ",";
    const innerEls = getDirectChildElements(el, "e");
    const serializedInner = innerEls.map((child) => serializeOmmlNode(child));
    const merged = mergeOmmlChildren(serializedInner, `${sepChr} `);
    return {
      display: `${begChr}${merged.display}${endChr}`,
      latex: `${begChr}${merged.latex}${endChr}`,
      complex: merged.complex,
      complexConstructs: merged.complexConstructs,
    };
  }
  if (OMML_COMPLEX_TAGS.has(ln) || !SUPPORTED_OMML_PASSTHROUGH_TAGS.has(ln)) {
    const children = getDirectChildElements(el).map((child) => serializeOmmlNode(child));
    const merged = mergeOmmlChildren(children, " ");
    const constructs = new Set(merged.complexConstructs);
    constructs.add(ln || "unknown-omml");
    return {
      display: merged.display.replace(/\s+/g, " ").trim(),
      latex: merged.latex.replace(/\s+/g, " ").trim(),
      complex: true,
      complexConstructs: [...constructs],
    };
  }
  const children = getDirectChildElements(el).map((child) => serializeOmmlNode(child));
  return mergeOmmlChildren(children);
}

const ROMAN_NUMERALS: readonly (readonly [number, string])[] = [
  [1000, "M"],
  [900, "CM"],
  [500, "D"],
  [400, "CD"],
  [100, "C"],
  [90, "XC"],
  [50, "L"],
  [40, "XL"],
  [10, "X"],
  [9, "IX"],
  [5, "V"],
  [4, "IV"],
  [1, "I"],
];

function toRomanNumeral(count: number): string {
  if (count < 1 || count > 3999) return String(count);
  let remaining = count;
  let out = "";
  for (const [value, symbol] of ROMAN_NUMERALS) {
    while (remaining >= value) {
      out += symbol;
      remaining -= value;
    }
  }
  return out;
}

function formatListMarker(numFmt: string, count: number, lvlText?: string): string {
  const normalized = numFmt.toLowerCase();
  if (normalized === "bullet") return "•";
  let token: string;
  switch (normalized) {
    case "lowerletter": {
      if (count < 1) {
        token = String(count);
      } else {
        const code = ((count - 1) % 26) + 97;
        token = String.fromCharCode(code);
      }
      break;
    }
    case "upperletter": {
      if (count < 1) {
        token = String(count);
      } else {
        const code = ((count - 1) % 26) + 65;
        token = String.fromCharCode(code);
      }
      break;
    }
    case "lowerroman":
      token = toRomanNumeral(count).toLowerCase();
      break;
    case "upperroman":
      token = toRomanNumeral(count);
      break;
    default:
      token = String(count);
      break;
  }
  const trimmedLvlText = lvlText?.trim() ?? "";
  if (
    trimmedLvlText.length > 0 &&
    trimmedLvlText.length <= MAX_LVL_TEXT_LENGTH &&
    /^[^%]*%\d+[^%]*$/.test(trimmedLvlText)
  ) {
    return trimmedLvlText.replace(/%\d+/, token);
  }
  return `${token}.`;
}

function resolveParagraphListPrefix(
  paragraph: XmlElement,
  stylesMap: ReadonlyMap<string, StyleMeta>,
  numFormats: ReadonlyMap<string, NumberingLevelInfo>,
  listCounters: Map<string, number>,
): string {
  const pPr = getDirectChildElements(paragraph, "pPr")[0];
  const pStyleEl = getDirectChildElements(pPr ?? null, "pStyle")[0];
  const styleId = getAttrByLocalName(pStyleEl ?? null, "val") ?? "";
  const styleMeta = stylesMap.get(styleId);
  const numPrEl = getDirectChildElements(pPr ?? null, "numPr")[0];
  const styleLower = (styleMeta?.name ?? styleId).toLowerCase();
  const isHeadingStyle =
    styleLower === "title" ||
    styleLower.startsWith("heading") ||
    styleMeta?.outlineLevel !== undefined;
  if (isHeadingStyle || !numPrEl) return "";
  const ilvlEl = getDirectChildElements(numPrEl, "ilvl")[0];
  const numIdEl = getDirectChildElements(numPrEl, "numId")[0];
  const ilvl = getAttrByLocalName(ilvlEl ?? null, "val") ?? "0";
  const numId = getAttrByLocalName(numIdEl ?? null, "val") ?? "0";
  if (numId === "0") return "";
  const fmt = numFormats.get(`${numId}:${ilvl}`) ?? {
    numFmt: "decimal",
    lvlText: "•",
    start: 1,
  };
  const counterKey = `${numId}:${ilvl}`;
  const current = listCounters.get(counterKey);
  const nextCount = current === undefined ? fmt.start : current + 1;
  listCounters.set(counterKey, nextCount);
  return `${formatListMarker(fmt.numFmt, nextCount, fmt.lvlText)} `;
}

function parseStylesMap(
  pkg: BoundedOoxmlPackage,
  docRels: Map<string, OoxmlRelationship>,
  maxXmlBytes: number,
): Map<string, StyleMeta> {
  const map = new Map<string, StyleMeta>();
  let stylesPath: string | undefined;
  for (const rel of docRels.values()) {
    if (
      rel.targetMode === "Internal" &&
      rel.resolvedPartPath &&
      rel.type.toLowerCase().endsWith("/styles")
    ) {
      stylesPath = rel.resolvedPartPath;
      break;
    }
  }
  const entry = getPackageEntry(pkg, stylesPath ?? "word/styles.xml");
  if (!entry) {
    return map;
  }
  const doc = parseSafeXml(entry.buffer, entry.path, maxXmlBytes);
  for (const st of getElementsByLocalName(doc.documentElement, "style")) {
    const styleId = getAttrByLocalName(st, "styleId");
    if (!styleId) {
      continue;
    }
    const nameEl = getDirectChildElements(st, "name")[0];
    const name = getAttrByLocalName(nameEl ?? null, "val") ?? styleId;
    const pPr = getDirectChildElements(st, "pPr")[0];
    const outLvlEl = getDirectChildElements(pPr ?? null, "outlineLvl")[0];
    const rawLvl = getAttrByLocalName(outLvlEl ?? null, "val");
    const outlineLevel = rawLvl !== null ? Number(rawLvl) : undefined;
    map.set(styleId, {
      name,
      outlineLevel:
        outlineLevel !== undefined && Number.isInteger(outlineLevel) ? outlineLevel : undefined,
    });
  }
  return map;
}

function parseNumberingFormats(
  pkg: BoundedOoxmlPackage,
  docRels: Map<string, OoxmlRelationship>,
  maxXmlBytes: number,
): Map<string, NumberingLevelInfo> {
  const result = new Map<string, NumberingLevelInfo>();
  let numberingPath: string | undefined;
  for (const rel of docRels.values()) {
    if (
      rel.targetMode === "Internal" &&
      rel.resolvedPartPath &&
      rel.type.toLowerCase().endsWith("/numbering")
    ) {
      numberingPath = rel.resolvedPartPath;
      break;
    }
  }
  const entry = getPackageEntry(pkg, numberingPath ?? "word/numbering.xml");
  if (!entry) {
    return result;
  }
  const doc = parseSafeXml(entry.buffer, entry.path, maxXmlBytes);

  const abstractMap = new Map<string, Map<string, NumberingLevelInfo>>();
  for (const ab of getElementsByLocalName(doc.documentElement, "abstractNum")) {
    const abId = getAttrByLocalName(ab, "abstractNumId");
    if (!abId) {
      continue;
    }
    const lvls = new Map<string, NumberingLevelInfo>();
    for (const lvl of getDirectChildElements(ab, "lvl")) {
      const ilvl = getAttrByLocalName(lvl, "ilvl") ?? "0";
      const fmtEl = getDirectChildElements(lvl, "numFmt")[0];
      const txtEl = getDirectChildElements(lvl, "lvlText")[0];
      const startEl = getDirectChildElements(lvl, "start")[0];
      const rawStart = getAttrByLocalName(startEl ?? null, "val")?.trim();
      const parsedStart =
        rawStart !== undefined && /^\d+$/.test(rawStart) ? Number.parseInt(rawStart, 10) : 1;
      const start =
        Number.isInteger(parsedStart) && parsedStart >= 0 && parsedStart <= MAX_LIST_START
          ? parsedStart
          : 1;
      const rawLvlText = (getAttrByLocalName(txtEl ?? null, "val") ?? "•").trim();
      const lvlText = rawLvlText.length <= MAX_LVL_TEXT_LENGTH ? rawLvlText : "";
      lvls.set(ilvl, {
        numFmt: getAttrByLocalName(fmtEl ?? null, "val") ?? "decimal",
        lvlText,
        start,
      });
    }
    abstractMap.set(abId, lvls);
  }

  for (const num of getElementsByLocalName(doc.documentElement, "num")) {
    const numId = getAttrByLocalName(num, "numId");
    const abRef = getDirectChildElements(num, "abstractNumId")[0];
    const abId = getAttrByLocalName(abRef ?? null, "val");
    if (!numId || !abId) {
      continue;
    }
    const lvls = abstractMap.get(abId);
    if (!lvls) {
      continue;
    }
    const startOverrides = new Map<string, number>();
    for (const ov of getDirectChildElements(num, "lvlOverride")) {
      const ovIlvl = getAttrByLocalName(ov, "ilvl");
      const soEl = getDirectChildElements(ov, "startOverride")[0];
      const rawSo = getAttrByLocalName(soEl ?? null, "val")?.trim();
      if (ovIlvl !== null && rawSo !== undefined && /^\d+$/.test(rawSo)) {
        const val = Number.parseInt(rawSo, 10);
        if (Number.isInteger(val) && val >= 0 && val <= MAX_LIST_START) {
          startOverrides.set(ovIlvl, val);
        }
      }
    }
    for (const [ilvl, info] of lvls.entries()) {
      const overrideStart = startOverrides.get(ilvl);
      result.set(
        `${numId}:${ilvl}`,
        overrideStart !== undefined ? { ...info, start: overrideStart } : info,
      );
    }
  }

  return result;
}

/** Content controls and custom XML can wrap blocks, rows and cells. Neither changes the layout. */
function getWordChildren(container: XmlElement, depth = 0): XmlElement[] {
  return getDirectChildElements(container).flatMap((child) => {
    if (isWithdrawnWordRevision(child)) return [];
    if (depth >= MAX_WORD_WRAPPERS) return [child];
    if (isOoxmlElement(child, WORDPROCESSING_NAMESPACE, "sdt"))
      return getDirectChildElements(child, "sdtContent").flatMap((content) =>
        getWordChildren(content, depth + 1),
      );
    if (
      child.namespaceURI === WORDPROCESSING_NAMESPACE &&
      ["customXml", "ins", "moveTo"].includes(child.localName ?? "")
    )
      return getWordChildren(child, depth + 1);
    return [child];
  });
}

function currentRow(row: XmlElement) {
  return !getDirectChildElements(row, "trPr").some(
    (pr) => getDirectChildElements(pr, "del").length,
  );
}

function currentCell(cell: XmlElement) {
  return !getDirectChildElements(cell, "tcPr").some(
    (pr) => getDirectChildElements(pr, "cellDel").length,
  );
}

function hasHeader(row: XmlElement) {
  const header = getDirectChildElements(
    getDirectChildElements(row, "trPr")[0] ?? null,
    "tblHeader",
  )[0];
  return (
    !!header &&
    !["0", "off", "false"].includes(getAttrByLocalName(header, "val")?.toLowerCase() ?? "")
  );
}

function getWordChildrenNamed(container: XmlElement, localName: string): XmlElement[] {
  return getWordChildren(container).filter((child) =>
    isOoxmlElement(child, WORDPROCESSING_NAMESPACE, localName),
  );
}

function parseRawDocxTable(
  tblEl: XmlElement,
  stylesMap: ReadonlyMap<string, StyleMeta>,
  numFormats: ReadonlyMap<string, NumberingLevelInfo>,
  listCounters: Map<string, number>,
  onExtractedChars?: (delta: number) => void,
): RawOfficeTableRow[] {
  const trEls = getWordChildrenNamed(tblEl, "tr").filter(currentRow);
  const rows: RawOfficeTableRow[] = [];

  for (const tr of trEls) {
    const trPr = getDirectChildElements(tr, "trPr")[0];
    const isExplicitHeader = hasHeader(tr);
    const gridBeforeEl = getDirectChildElements(trPr ?? null, "gridBefore")[0];
    const gridAfterEl = getDirectChildElements(trPr ?? null, "gridAfter")[0];
    const gridBefore = Math.max(
      0,
      Number(getAttrByLocalName(gridBeforeEl ?? null, "val") ?? "0") || 0,
    );
    const gridAfter = Math.max(
      0,
      Number(getAttrByLocalName(gridAfterEl ?? null, "val") ?? "0") || 0,
    );

    const cells: RawOfficeTableCell[] = [];
    for (const tc of getWordChildrenNamed(tr, "tc").filter(currentCell)) {
      const tcPr = getDirectChildElements(tc, "tcPr")[0];
      const gridSpanEl = getDirectChildElements(tcPr ?? null, "gridSpan")[0];
      const colSpan = Math.max(
        1,
        Number(getAttrByLocalName(gridSpanEl ?? null, "val") ?? "1") || 1,
      );
      const vMergeEl = getDirectChildElements(tcPr ?? null, "vMerge")[0];
      let verticalMerge: "none" | "restart" | "continue" = "none";
      if (vMergeEl) {
        const val = getAttrByLocalName(vMergeEl, "val");
        verticalMerge = val === "restart" ? "restart" : "continue";
      }

      let unreadable = false;
      let hasOmittedVisual = false;
      const cellParagraphs: string[] = [];
      for (const block of getWordChildren(tc)) {
        // A nested table is read as its own segment.
        if (
          block.namespaceURI === WORDPROCESSING_NAMESPACE &&
          (block.localName === "tcPr" ||
            block.localName === "tbl" ||
            WORD_PARAGRAPH_METADATA.has(block.localName ?? ""))
        ) {
          continue;
        }
        if (!isOoxmlElement(block, WORDPROCESSING_NAMESPACE, "p")) {
          unreadable = true;
          continue;
        }
        const { parts, hasOmittedText, hasOmittedMath, hasVisualContent } =
          readWordParagraph(block);
        if (hasOmittedText || hasOmittedMath) {
          unreadable = true;
        }
        if (hasVisualContent) {
          hasOmittedVisual = true;
        }
        const rawChunks: string[] = [];
        for (const part of parts) {
          let chunk: string;
          if (part.kind === "text") {
            chunk = part.preserveSpace || part.text.trim() ? part.text : "";
          } else {
            const equation = serializeOmmlNode(part.element);
            unreadable ||= equation.complex || !equation.display.trim();
            chunk = equation.complex ? "" : equation.display;
          }
          if (chunk.length > 0) {
            onExtractedChars?.(chunk.length);
            rawChunks.push(chunk);
          }
        }
        const rawText = rawChunks.join("");
        let text = rawText;
        if (rawText.trim().length > 0) {
          const listPrefix = resolveParagraphListPrefix(block, stylesMap, numFormats, listCounters);
          if (listPrefix && !rawText.trimStart().startsWith(listPrefix.trim())) {
            onExtractedChars?.(listPrefix.length);
            text = `${listPrefix}${rawText}`;
          }
        }
        if (parts.length === 0 && hasVisualContent) {
          continue;
        }
        if (cellParagraphs.length > 0) {
          onExtractedChars?.(1);
        }
        cellParagraphs.push(text);
      }
      const text = cellParagraphs.some((line) => line.length > 0) ? cellParagraphs.join("\n") : "";
      if (!unreadable && text.trim().length === 0 && hasOmittedVisual) {
        unreadable = true;
      }

      cells.push({
        colSpan,
        verticalMerge,
        text,
        unreadable,
        ...(hasOmittedVisual ? { hasOmittedVisual: true } : {}),
      });
    }

    rows.push({
      isExplicitHeader,
      gridBefore,
      gridAfter,
      cells,
    });
  }

  return rows;
}

interface DocxBlock {
  readonly kind: "paragraph" | "table" | "skipped-table" | "omitted";
  readonly element: XmlElement;
  readonly elementId: string;
  /** Only top-level body paragraphs are numbered. */
  readonly paragraphNumber?: number;
}

/**
 * Lists body paragraphs and tables in reading order. A table that holds another table is page
 * layout, so its cells are read as ordinary blocks, row by row. If one of its rows is marked as a
 * header it is real data: it stays a table, and the tables inside it follow.
 */
function collectBodyBlocks(bodyEl: XmlElement): DocxBlock[] {
  const blocks: DocxBlock[] = [];
  const collectTable = (element: XmlElement, elementId: string, depth: number): void => {
    if (depth > MAX_TABLE_DEPTH) {
      blocks.push({ kind: "skipped-table", element, elementId });
      return;
    }
    const members = (container: XmlElement, name: string) =>
      getWordChildren(container).filter((child) => {
        if (isOoxmlElement(child, WORDPROCESSING_NAMESPACE, name)) return true;
        if (
          child.namespaceURI === WORDPROCESSING_NAMESPACE &&
          ["customXml", "sdt", "ins", "moveTo", "altChunk"].includes(child.localName ?? "")
        ) {
          blocks.push({ kind: "omitted", element: child, elementId });
        }
        return false;
      });
    const cells: { cell: XmlElement; cellId: string }[] = [];
    let header = false;
    for (const [r, row] of members(element, "tr").entries()) {
      if (!currentRow(row)) continue;
      header ||= hasHeader(row);
      for (const [c, cell] of members(row, "tc").entries()) {
        if (!currentCell(cell)) continue;
        cells.push({ cell, cellId: `${elementId}/tr[${r + 1}]/tc[${c + 1}]` });
      }
    }
    const isLayout =
      !header && cells.some(({ cell }) => getWordChildrenNamed(cell, "tbl").length > 0);
    if (!isLayout) blocks.push({ kind: "table", element, elementId });
    for (const { cell, cellId } of cells) collect(cell, cellId, depth, isLayout);
  };
  const collect = (
    container: XmlElement,
    parentId: string,
    depth: number,
    includeParagraphs: boolean,
  ): void => {
    let paragraphs = 0;
    let tables = 0;
    for (const child of getWordChildren(container)) {
      if (isOoxmlElement(child, WORDPROCESSING_NAMESPACE, "tbl")) {
        tables += 1;
        collectTable(child, `${parentId}/tbl[${tables}]`, depth + 1);
      } else if (includeParagraphs && isOoxmlElement(child, WORDPROCESSING_NAMESPACE, "p")) {
        paragraphs += 1;
        blocks.push({
          kind: "paragraph",
          element: child,
          elementId: `${parentId}/p[${paragraphs}]`,
          ...(depth === 0 ? { paragraphNumber: paragraphs } : {}),
        });
      } else if (
        includeParagraphs &&
        !(
          child.namespaceURI === WORDPROCESSING_NAMESPACE &&
          (child.localName === "tcPr" ||
            child.localName === "sectPr" ||
            WORD_PARAGRAPH_METADATA.has(child.localName ?? ""))
        )
      ) {
        blocks.push({ kind: "omitted", element: child, elementId: parentId });
      }
    }
  };
  collect(bodyEl, "docx:body", 0, true);
  return blocks;
}

/**
 * Extracts a native DOCX document into a validated canonical `SourceDocument` with enriched
 * `ingestion` v1 metadata, zero fabricated page numbers, zero visual asset descriptors without
 * retained bytes, strict auxiliary isolation, and enforced DEC-002 resource bounds.
 */
export function extractNativeDocxDocument(
  input: NativeDocxExtractInput,
  options: NativeDocxExtractOptions = {},
): SourceDocument {
  const cfg: NativeOfficeExtractionLimits = resolveNativeOfficeLimits(options.limits);
  const checkCancelled = (): void => {
    if (options.signal?.aborted) {
      throw new OoxmlSecurityError("CANCELLED", "Native DOCX extraction was cancelled.");
    }
  };

  checkCancelled();
  const pkg = openBoundedOoxmlPackage(input.content, input.fileName, cfg, options.signal);

  try {
    const packageWarnings: string[] = [...pkg.warnings];
    const discovered = discoverOoxmlMainDocument(pkg, "docx", cfg.maxXmlBytes, packageWarnings);

    const mainEntry = getPackageEntry(pkg, discovered.mainPartPath);
    if (!mainEntry) {
      throw new OoxmlSecurityError(
        "MISSING_REQUIRED_PART",
        `DOCX main document part "${discovered.mainPartPath}" is missing.`,
      );
    }

    const docXml = parseSafeXml(mainEntry.buffer, mainEntry.path, cfg.maxXmlBytes);
    const rootEl = docXml.documentElement;
    if (!rootEl) {
      throw new OoxmlSecurityError(
        "XML_MALFORMED",
        `DOCX main document "${mainEntry.path}" is missing a root element.`,
      );
    }
    const rootLocalName = rootEl.localName || rootEl.nodeName.split(":").pop();
    if (!isOoxmlElement(rootEl, WORDPROCESSING_NAMESPACE, "document")) {
      throw new OoxmlSecurityError(
        "UNSUPPORTED_FILE_TYPE",
        `Expected WordprocessingML <w:document> root in "${mainEntry.path}", found {${rootEl.namespaceURI}}<${rootLocalName}>. Unsupported WordprocessingML variant.`,
      );
    }
    const bodyEl = getDirectChildElements(rootEl, "body").find(
      (el) => el.namespaceURI === WORDPROCESSING_NAMESPACE,
    );
    if (!bodyEl) {
      throw new OoxmlSecurityError(
        "XML_MALFORMED",
        `DOCX main document "${mainEntry.path}" is missing required <w:body>.`,
      );
    }

    const docRels = parseOoxmlRelationships(
      pkg,
      mainEntry.path,
      buildPartRelsPath(mainEntry.path),
      cfg.maxXmlBytes,
      packageWarnings,
    );
    const stylesMap = parseStylesMap(pkg, docRels, cfg.maxXmlBytes);
    const numFormats = parseNumberingFormats(pkg, docRels, cfg.maxXmlBytes);

    const warnings: ExtractionWarning[] = [];
    const segments: SourceSegment[] = [];
    const segmentEvidence: SourceSegmentEvidence[] = [];
    const auxiliaryContent: SourceAuxiliaryContent[] = [];
    const unresolvedVisuals: UnresolvedSourceVisual[] = [];

    let totalExtractedCharacters = 0;
    let totalExtractedBlocks = 0;

    const recordExtractedBudget = (textLength: number): void => {
      totalExtractedBlocks += 1;
      totalExtractedCharacters += textLength;
      if (totalExtractedBlocks > cfg.maxExtractedBlocks) {
        throw new OoxmlSecurityError(
          "EXTRACTION_LIMIT_EXCEEDED",
          `Extracted content exceeds the ${cfg.maxExtractedBlocks}-block limit.`,
        );
      }
      if (totalExtractedCharacters > cfg.maxExtractedCharacters) {
        throw new OoxmlSecurityError(
          "EXTRACTION_LIMIT_EXCEEDED",
          `Extracted content exceeds the ${cfg.maxExtractedCharacters}-character limit.`,
        );
      }
    };

    const addWarning = (
      code: ExtractionWarningCode,
      message: string,
      paragraphNumber?: number,
    ): number => {
      const idx = warnings.length;
      warnings.push({
        code,
        message,
        ...(paragraphNumber !== undefined
          ? { locator: { kind: "docx-paragraph" as const, paragraphNumber } }
          : {}),
      });
      return idx;
    };

    for (const msg of packageWarnings) {
      addWarning("OTHER_LIMITATION", msg);
    }

    if (discovered.isMacroEnabledContentType || discovered.activeContentParts.length > 0) {
      const partList =
        discovered.activeContentParts.length > 0
          ? ` (${discovered.activeContentParts.join(", ")})`
          : "";
      addWarning(
        "OTHER_LIMITATION",
        `Macro-enabled or active content detected in DOCX package${partList}; active content was skipped and never executed.`,
      );
    }

    const addUnresolved = (params: {
      readonly reasonCode: UnresolvedSourceVisualReasonCode;
      readonly warningCode: ExtractionWarningCode;
      readonly explanation: string;
      readonly provenance: SourceDocxProvenance;
      readonly paragraphNumber?: number;
      readonly limitations?: readonly string[];
      readonly embeddedImage?: {
        readonly bytes: Buffer;
        readonly mimeType: "image/png" | "image/jpeg";
      };
    }): void => {
      const id = randomUUID();
      if (params.embeddedImage) options.collectImage?.(id, params.embeddedImage);
      const warningIndex = addWarning(
        params.warningCode,
        params.explanation,
        params.paragraphNumber,
      );
      unresolvedVisuals.push({
        id,
        reasonCode: params.reasonCode,
        explanation: params.explanation,
        provenance: params.provenance,
        ...(params.limitations !== undefined && params.limitations.length > 0
          ? { limitations: [...params.limitations] }
          : {}),
        warningIndex,
      });
    };

    const listCounters = new Map<string, number>();
    let bodyOrderIndex = 0;

    const omittedTables = new Set<string>();
    function reportOmission(path: string, paragraphNumber?: number) {
      const table = path.match(/^.*\/tbl\[\d+\]/)?.[0];
      if (!table) {
        addWarning("UNREADABLE_CONTENT", DOCX_CONTENT_OMITTED, paragraphNumber);
      } else if (!omittedTables.has(table)) {
        omittedTables.add(table);
        addWarning("UNREADABLE_CONTENT", `Native DOCX table ${table}. ${TABLE_CONTENT_OMITTED}`);
      }
    }
    for (const { kind, element: child, elementId, paragraphNumber } of collectBodyBlocks(bodyEl)) {
      checkCancelled();

      if (kind === "omitted") {
        reportOmission(elementId);
        continue;
      }

      if (kind === "skipped-table") {
        addWarning("OMITTED_VISUAL_CONTENT", `Native DOCX table ${elementId} ${TABLE_TOO_DEEP}`);
        continue;
      }

      if (kind === "table") {
        bodyOrderIndex += 1;
        const provenance: SourceDocxProvenance = {
          kind: "docx",
          granularity: "structural-element",
          section: "body",
          elementId,
          structuralOrder: bodyOrderIndex,
          sourcePart: mainEntry.path,
        };

        let pendingTableCharacters = 0;
        const onTableChars = (delta: number): void => {
          pendingTableCharacters += delta;
          if (totalExtractedCharacters + pendingTableCharacters > cfg.maxExtractedCharacters) {
            throw new OoxmlSecurityError(
              "EXTRACTION_LIMIT_EXCEEDED",
              `Extracted content exceeds the ${cfg.maxExtractedCharacters}-character limit.`,
            );
          }
        };
        const rawRows = parseRawDocxTable(child, stylesMap, numFormats, listCounters, onTableChars);
        const grid = getDirectChildElements(child, "tblGrid")[0];
        const mapped = mapOfficeTableToSourceTable({
          rows: rawRows,
          gridColumnCount: getDirectChildElements(grid ?? null, "gridCol").length,
        });

        if (mapped.kind === "empty") {
          if (rawRows.length > 0) {
            addWarning(
              "OTHER_LIMITATION",
              `Native DOCX table ${elementId} contained no readable cell text and was skipped.`,
            );
          }
          continue;
        }

        if (mapped.kind === "unrepresentable") {
          const warningIndex = addWarning(mapped.warningCode, mapped.explanation);
          if (mapped.fallbackText !== undefined) {
            recordExtractedBudget(mapped.fallbackText.length);
            const segId = randomUUID();
            const evidence: SourceSegmentEvidence = {
              segmentId: segId,
              kind: "text",
              origin: "native",
              provenance,
              extractionLosses: [
                {
                  reason: mapped.reason,
                  explanation: mapped.explanation,
                  warningIndex,
                },
              ],
            };
            segments.push({
              id: segId,
              text: mapped.fallbackText,
            });
            segmentEvidence.push(evidence);
          }
          continue;
        }

        const losses: SourceEvidenceExtractionLoss[] = mapped.extractionLosses.map((loss) => ({
          reason: loss.reason,
          explanation: loss.explanation,
          warningIndex: addWarning(loss.warningCode, loss.explanation),
        }));

        const segId = randomUUID();
        const evidence: SourceSegmentEvidence = {
          segmentId: segId,
          kind: "table",
          origin: "native",
          provenance,
          table: mapped.table,
          ...(losses.length > 0 ? { extractionLosses: losses } : {}),
        };
        const projectedText = projectSourceSegmentText(evidence);
        recordExtractedBudget(projectedText.length);
        segments.push({
          id: segId,
          text: projectedText,
        });
        segmentEvidence.push(evidence);
        continue;
      }

      const pStructuralId = elementId;
      const numbered = paragraphNumber === undefined ? {} : { paragraphNumber };
      const locator =
        paragraphNumber === undefined
          ? {}
          : { locator: { kind: "docx-paragraph" as const, paragraphNumber } };

      // 1. Body paragraph text (including headings and numbered/bulleted lists)
      const pPr = getDirectChildElements(child, "pPr")[0];
      const pStyleEl = getDirectChildElements(pPr ?? null, "pStyle")[0];
      const styleId = getAttrByLocalName(pStyleEl ?? null, "val") ?? "";
      const styleMeta = stylesMap.get(styleId);

      const styleLower = (styleMeta?.name ?? styleId).toLowerCase();
      const isHeadingStyle =
        styleLower === "title" ||
        styleLower.startsWith("heading") ||
        styleMeta?.outlineLevel !== undefined;

      const listPrefix = resolveParagraphListPrefix(child, stylesMap, numFormats, listCounters);

      const { parts, hasOmittedMath, hasOmittedText } = readWordParagraph(child);
      if (hasOmittedText && !hasOmittedMath) reportOmission(elementId, paragraphNumber);
      const hasEquation = parts.some((part) => part.kind === "equation");
      if (hasOmittedMath) {
        addWarning(
          "LAYOUT_UNCERTAIN",
          "A native equation in unsupported paragraph markup was omitted because its reading order could not be established.",
          paragraphNumber,
        );
      }
      let mathIndex = 0;
      let textIndex = 0;
      let prefixPending = listPrefix.length > 0;
      for (const part of parts) {
        if (part.kind === "text") {
          const normalized = part.preserveSpace ? part.text : part.text.replace(/[ \t]+/g, " ");
          const plainText = hasEquation || part.preserveSpace ? normalized : normalized.trim();
          if (!plainText.trim()) {
            if (hasEquation && part.preserveSpace && plainText.length > 0) {
              addWarning(
                "LAYOUT_UNCERTAIN",
                "A preserved whitespace-only text span beside an equation cannot be represented as a separate segment.",
                paragraphNumber,
              );
            }
            continue;
          }
          const needsPrefix = prefixPending && !plainText.startsWith(listPrefix.trim());
          const expectedLength = plainText.length + (needsPrefix ? listPrefix.length : 0);
          if (totalExtractedCharacters + expectedLength > cfg.maxExtractedCharacters) {
            throw new OoxmlSecurityError(
              "EXTRACTION_LIMIT_EXCEEDED",
              `Extracted content exceeds the ${cfg.maxExtractedCharacters}-character limit.`,
            );
          }
          const finalText = needsPrefix ? `${listPrefix}${plainText}` : plainText;
          prefixPending = false;
          textIndex += 1;
          bodyOrderIndex += 1;
          recordExtractedBudget(finalText.length);
          const segId = randomUUID();
          segments.push({
            id: segId,
            text: finalText,
            ...locator,
          });
          segmentEvidence.push({
            segmentId: segId,
            kind: "text",
            origin: "native",
            provenance: {
              kind: "docx",
              granularity: "structural-element",
              section: "body",
              elementId:
                (hasEquation ? `${pStructuralId}/text[${textIndex}]` : pStructuralId) +
                (isHeadingStyle && textIndex === 1 ? DOCX_HEADING_SUFFIX : ""),
              ...numbered,
              structuralOrder: bodyOrderIndex,
              sourcePart: mainEntry.path,
            },
          });
          continue;
        }

        const mEl = part.element;
        mathIndex += 1;
        const mathElementId = `${pStructuralId}/math[${mathIndex}]`;
        const rawOmmlXml = xmlSerializer.serializeToString(mEl).trim();
        const serialized = serializeOmmlNode(mEl);
        const display = serialized.display.replace(/\s+/g, " ").trim();
        const latex = serialized.latex.replace(/\s+/g, " ").trim();

        const candidateEquation: SourceEquation = {
          ...(display.length > 0 ? { displayText: display } : {}),
          ...(!serialized.complex && latex.length > 0
            ? { latex: { source: latex, derivation: "normalized" as const } }
            : {}),
          ...(rawOmmlXml.length > 0
            ? { nativeRepresentation: { format: "omml" as const, source: rawOmmlXml } }
            : {}),
          ...(serialized.complex ? { isApproximate: true } : {}),
        };

        // Validate candidate; if latex or displayText fails strict math checks, fall back cleanly to valid native OMML.
        let validatedEquation = SourceEquationSchema.safeParse(candidateEquation);
        let equationApproximated = serialized.complex;
        if (!validatedEquation.success && candidateEquation.latex !== undefined) {
          const withoutLatex: SourceEquation = {
            ...(candidateEquation.displayText !== undefined
              ? { displayText: candidateEquation.displayText }
              : {}),
            ...(candidateEquation.nativeRepresentation !== undefined
              ? { nativeRepresentation: candidateEquation.nativeRepresentation }
              : {}),
            isApproximate: true,
          };
          validatedEquation = SourceEquationSchema.safeParse(withoutLatex);
          equationApproximated = true;
        }
        if (!validatedEquation.success && candidateEquation.nativeRepresentation !== undefined) {
          validatedEquation = SourceEquationSchema.safeParse({
            nativeRepresentation: candidateEquation.nativeRepresentation,
            isApproximate: true,
          });
          equationApproximated = true;
        }

        if (!validatedEquation.success) {
          if (rawOmmlXml.length > 0) {
            bodyOrderIndex += 1;
            addUnresolved({
              reasonCode: "UNREADABLE_SOURCE",
              warningCode: "UNREADABLE_CONTENT",
              explanation: `Native DOCX equation at ${mathElementId} could not be parsed into readable mathematical content; export to PDF if visual recovery is required.`,
              provenance: {
                kind: "docx",
                granularity: "structural-element",
                section: "body",
                elementId: mathElementId,
                ...numbered,
                structuralOrder: bodyOrderIndex,
                sourcePart: mainEntry.path,
              },
              paragraphNumber,
            });
          }
          continue;
        }

        bodyOrderIndex += 1;
        const mathProvenance: SourceDocxProvenance = {
          kind: "docx",
          granularity: "structural-element",
          section: "body",
          elementId: mathElementId,
          ...numbered,
          structuralOrder: bodyOrderIndex,
          sourcePart: mainEntry.path,
        };

        const extractionLosses: SourceEvidenceExtractionLoss[] = [];
        const limitations: string[] = [];
        if (equationApproximated) {
          const constructDetail =
            serialized.complexConstructs.length > 0
              ? ` (${serialized.complexConstructs.join(", ")})`
              : "";
          const explanation = `Complex native OMML equation at ${mathElementId}${constructDetail} was recovered approximately with raw OMML preserved; exact LaTeX was not fabricated. Export to PDF if visual verification is required.`;
          const warningIndex = addWarning("LAYOUT_UNCERTAIN", explanation, paragraphNumber);
          limitations.push(explanation);
          extractionLosses.push({
            reason: "layout-loss",
            explanation,
            warningIndex,
          });
        }

        const segId = randomUUID();
        const evidence: SourceSegmentEvidence = {
          segmentId: segId,
          kind: "equation",
          origin: "native",
          provenance: mathProvenance,
          equation: validatedEquation.data,
          ...(limitations.length > 0 ? { limitations } : {}),
          ...(extractionLosses.length > 0 ? { extractionLosses } : {}),
        };
        const projectedText = projectSourceSegmentText(evidence);
        recordExtractedBudget(projectedText.length);
        segments.push({
          id: segId,
          text: projectedText,
          ...locator,
        });
        segmentEvidence.push(evidence);
      }

      // 3. Drawings, text boxes, SmartArt, and embedded/linked images (<w:drawing>, <w:pict>)
      let visualIdx = 0;
      let textboxIdx = 0;
      const preparingImages = options.collectImage !== undefined;
      const drawingEls = [
        ...getCurrentWordElements(child, "drawing", preparingImages),
        ...getCurrentWordElements(child, "pict", preparingImages),
      ];

      for (const drawingEl of drawingEls) {
        const drawingProperties = getCurrentWordElements(drawingEl, "docPr").find(
          (el) =>
            el.namespaceURI ===
            "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
        );
        const altText = drawingProperties?.getAttribute("descr");
        const altTextNote = altText?.trim() ? ` Source alternate text: "${altText}".` : "";
        const withAltText = (explanation: string): string => {
          if (altTextNote) recordExtractedBudget(altTextNote.length);
          return explanation + altTextNote;
        };
        const isFloating = getCurrentWordElements(drawingEl, "anchor").length > 0;

        // 3a. SmartArt
        if (getCurrentWordElements(drawingEl, "relIds").length > 0) {
          visualIdx += 1;
          bodyOrderIndex += 1;
          const elementId = `${pStructuralId}/visual[${visualIdx}]`;
          addUnresolved({
            reasonCode: "UNSUPPORTED_VISUAL_STRUCTURE",
            warningCode: "OMITTED_VISUAL_CONTENT",
            explanation: `Unsupported SmartArt diagram detected at ${elementId}; export this DOCX to PDF for visual recovery.`,
            provenance: {
              kind: "docx",
              granularity: "structural-element",
              section: "body",
              elementId,
              ...numbered,
              structuralOrder: bodyOrderIndex,
              sourcePart: mainEntry.path,
            },
            paragraphNumber,
          });
          continue;
        }

        // 3b. Floating / embedded text boxes (<w:txbxContent>) -> auxiliary content + unresolved spatial layout
        const txbxEls = getCurrentWordElements(drawingEl, "txbxContent");
        if (txbxEls.length > 0) {
          const boxTexts: string[] = [];
          for (const tb of txbxEls) {
            for (const tp of getCurrentWordElements(tb, "p")) {
              const t = extractParagraphRunText(tp);
              if (t.length > 0) {
                boxTexts.push(t);
              }
            }
          }
          const combinedBoxText = boxTexts.join("\n").trim();
          textboxIdx += 1;
          bodyOrderIndex += 1;
          const textboxId = `${pStructuralId}/textbox[${textboxIdx}]`;

          if (combinedBoxText.length > 0) {
            recordExtractedBudget(combinedBoxText.length);
            auxiliaryContent.push({
              id: randomUUID(),
              kind: "other",
              text: combinedBoxText,
              origin: "native",
              provenance: {
                kind: "docx",
                granularity: "structural-element",
                section: "textbox",
                elementId: textboxId,
                sourcePart: mainEntry.path,
              },
              limitations: [
                "Floating or embedded Word text box content is isolated as auxiliary content because its reading order relative to body text cannot be guaranteed natively.",
              ],
            });
          }

          addUnresolved({
            reasonCode: "UNSUPPORTED_VISUAL_STRUCTURE",
            warningCode: "OMITTED_VISUAL_CONTENT",
            explanation: `Word text box detected at ${textboxId}${isFloating ? " (floating layout)" : ""}; raw text was isolated in auxiliary content, but spatial placement requires PDF export.`,
            provenance: {
              kind: "docx",
              granularity: "structural-element",
              section: "body",
              elementId: textboxId,
              ...numbered,
              structuralOrder: bodyOrderIndex,
              sourcePart: mainEntry.path,
            },
            paragraphNumber,
          });
          continue;
        }

        // 3c. Embedded or linked images (<a:blip> / VML <v:imagedata>)
        const mediaRefs: Array<{ readonly rId: string; readonly isExternalLinkAttr: boolean }> = [];
        for (const blip of getCurrentWordElements(drawingEl, "blip")) {
          const rEmbed = options.collectImage
            ? blip.getAttributeNS(OFFICE_RELATIONSHIPS_NAMESPACE, "embed")
            : getAttrByLocalName(blip, "embed");
          const rLink = options.collectImage
            ? blip.getAttributeNS(OFFICE_RELATIONSHIPS_NAMESPACE, "link")
            : getAttrByLocalName(blip, "link");
          if (rEmbed) {
            mediaRefs.push({ rId: rEmbed, isExternalLinkAttr: false });
          } else if (rLink) {
            mediaRefs.push({ rId: rLink, isExternalLinkAttr: true });
          }
        }
        for (const imgData of getCurrentWordElements(drawingEl, "imagedata")) {
          const rId =
            getAttrByLocalName(imgData, "id", true) ?? getAttrByLocalName(imgData, "relid");
          if (rId) {
            mediaRefs.push({ rId, isExternalLinkAttr: false });
          }
        }

        for (const ref of mediaRefs) {
          const rel = docRels.get(ref.rId);
          visualIdx += 1;
          bodyOrderIndex += 1;
          const imgElementId = `${pStructuralId}/img[${visualIdx}]`;

          if (!rel || rel.targetMode === "External" || ref.isExternalLinkAttr) {
            addUnresolved({
              reasonCode: "UNSUPPORTED_VISUAL_STRUCTURE",
              warningCode: "OMITTED_VISUAL_CONTENT",
              explanation: withAltText(
                `External or linked image (${ref.rId}) at ${imgElementId} was blocked and never fetched.`,
              ),
              provenance: {
                kind: "docx",
                granularity: "structural-element",
                section: "body",
                elementId: imgElementId,
                ...numbered,
                structuralOrder: bodyOrderIndex,
                sourcePart: mainEntry.path,
                relationshipId: ref.rId,
              },
              paragraphNumber,
            });
            continue;
          }

          if (options.collectImage && !isOfficeRelationshipType(rel.type, "image")) {
            addUnresolved({
              reasonCode: "UNSUPPORTED_VISUAL_STRUCTURE",
              warningCode: "OMITTED_VISUAL_CONTENT",
              explanation: withAltText(
                "The drawing relationship is not a supported image relationship.",
              ),
              provenance: {
                kind: "docx",
                granularity: "structural-element",
                section: "body",
                elementId: imgElementId,
                ...numbered,
                structuralOrder: bodyOrderIndex,
                sourcePart: mainEntry.path,
                relationshipId: ref.rId,
              },
              paragraphNumber,
            });
            continue;
          }

          const mediaEntry = rel.resolvedPartPath
            ? getPackageEntry(pkg, rel.resolvedPartPath)
            : undefined;
          if (!mediaEntry) {
            addUnresolved({
              reasonCode: "UNREADABLE_SOURCE",
              warningCode: "UNREADABLE_CONTENT",
              explanation: withAltText(
                `Embedded media part "${rel.resolvedPartPath ?? rel.target}" referenced by ${ref.rId} at ${imgElementId} is missing from the DOCX package.`,
              ),
              provenance: {
                kind: "docx",
                granularity: "structural-element",
                section: "body",
                elementId: imgElementId,
                ...numbered,
                structuralOrder: bodyOrderIndex,
                sourcePart: mainEntry.path,
                relationshipId: ref.rId,
              },
              paragraphNumber,
            });
            continue;
          }

          const inspected = inspectEmbeddedImageBytes(mediaEntry.buffer, mediaEntry.path, cfg);

          // Honor source-authored decoration metadata for images within the processing limits.
          if (
            !inspected.exceedsByteLimit &&
            !inspected.exceedsPixelLimit &&
            mediaRefs.length === 1 &&
            isOfficeImageDecorative(drawingEl)
          ) {
            continue;
          }

          const imgProvenance: SourceDocxProvenance = {
            kind: "docx",
            granularity: "structural-element",
            section: "body",
            elementId: imgElementId,
            ...numbered,
            structuralOrder: bodyOrderIndex,
            sourcePart: mainEntry.path,
            relationshipId: ref.rId,
          };

          if (inspected.exceedsByteLimit || inspected.exceedsPixelLimit) {
            addUnresolved({
              reasonCode: "PROCESSING_LIMIT_EXCEEDED",
              warningCode: "OMITTED_VISUAL_CONTENT",
              explanation: withAltText(
                `Embedded image "${mediaEntry.path}" at ${imgElementId} exceeds PaperForge image limits (10 MiB / 16 MP) and was skipped.`,
              ),
              provenance: imgProvenance,
              paragraphNumber,
              limitations: inspected.warnings,
            });
            continue;
          }

          if (!inspected.supportedRasterFormat) {
            addUnresolved({
              reasonCode: "UNSUPPORTED_MEDIA_FORMAT",
              warningCode: "OMITTED_VISUAL_CONTENT",
              explanation: withAltText(
                `Embedded media "${mediaEntry.path}" (${inspected.mimeType}) at ${imgElementId} has an unsupported format or unverifiable dimensions. Export this DOCX to PDF for visual recovery.`,
              ),
              provenance: imgProvenance,
              paragraphNumber,
              limitations: inspected.warnings,
            });
            continue;
          }

          const supportedPreparation =
            inspected.mimeType === "image/png" || inspected.mimeType === "image/jpeg";
          const dimSuffix =
            inspected.widthPx !== null && inspected.heightPx !== null
              ? ` (${inspected.mimeType}, ${inspected.widthPx}x${inspected.heightPx}px)`
              : ` (${inspected.mimeType})`;
          addUnresolved({
            reasonCode:
              options.collectImage && !supportedPreparation
                ? "UNSUPPORTED_MEDIA_FORMAT"
                : "VISUAL_PROCESSING_DISABLED",
            warningCode: "OMITTED_VISUAL_CONTENT",
            explanation: withAltText(
              options.collectImage
                ? `Embedded visual "${mediaEntry.path}"${dimSuffix} at ${imgElementId} remains unresolved.${supportedPreparation ? "" : " Office preparation supports embedded PNG and JPEG."}`
                : `Embedded visual "${mediaEntry.path}"${dimSuffix} at ${imgElementId} requires visual recovery. Export to PDF if visual extraction is required.`,
            ),
            provenance: imgProvenance,
            paragraphNumber,
            ...(options.collectImage && supportedPreparation
              ? { embeddedImage: { bytes: mediaEntry.buffer, mimeType: inspected.mimeType } }
              : {}),
            limitations: inspected.warnings,
          });
        }
      }

      // 4. Embedded OLE objects (<w:object> / <o:OLEObject>) — never executed
      const oleEls = getCurrentWordElements(child, "object", preparingImages);
      for (const ole of oleEls) {
        const oleObj = getCurrentWordElements(ole, "OLEObject")[0];
        const progId = getAttrByLocalName(oleObj ?? null, "ProgID") ?? "unknown-OLE";
        visualIdx += 1;
        bodyOrderIndex += 1;
        const oleId = `${pStructuralId}/ole[${visualIdx}]`;
        addUnresolved({
          reasonCode: "UNSUPPORTED_VISUAL_STRUCTURE",
          warningCode: "OMITTED_VISUAL_CONTENT",
          explanation: `Unsupported embedded OLE object (ProgID="${progId}") at ${oleId} was not executed; export this DOCX to PDF for visual recovery.`,
          provenance: {
            kind: "docx",
            granularity: "structural-element",
            section: "body",
            elementId: oleId,
            ...numbered,
            structuralOrder: bodyOrderIndex,
            sourcePart: mainEntry.path,
          },
          paragraphNumber,
        });
      }
    }

    // 5. Auxiliary parts (headers, footers, footnotes, endnotes, comments) strictly isolated from body
    type DirectAuxSection = Extract<
      SourceDocxSection,
      "header" | "footer" | "footnote" | "endnote" | "comment"
    >;
    const auxCandidates = new Map<string, DirectAuxSection>();

    for (const rel of docRels.values()) {
      if (rel.targetMode !== "Internal" || !rel.resolvedPartPath) {
        continue;
      }
      const lowerType = rel.type.toLowerCase();
      if (lowerType.endsWith("/header")) {
        auxCandidates.set(rel.resolvedPartPath, "header");
      } else if (lowerType.endsWith("/footer")) {
        auxCandidates.set(rel.resolvedPartPath, "footer");
      } else if (lowerType.endsWith("/footnotes")) {
        auxCandidates.set(rel.resolvedPartPath, "footnote");
      } else if (lowerType.endsWith("/endnotes")) {
        auxCandidates.set(rel.resolvedPartPath, "endnote");
      } else if (lowerType.endsWith("/comments")) {
        auxCandidates.set(rel.resolvedPartPath, "comment");
      }
    }

    // Include conventional Word auxiliary parts even if omitted from rels in minimal packages
    for (const partPath of [...pkg.entries.keys()].sort()) {
      if (auxCandidates.has(partPath)) {
        continue;
      }
      if (/^word\/header[^/]*\.xml$/i.test(partPath)) auxCandidates.set(partPath, "header");
      else if (/^word\/footer[^/]*\.xml$/i.test(partPath)) auxCandidates.set(partPath, "footer");
      else if (/^word\/footnotes\.xml$/i.test(partPath)) auxCandidates.set(partPath, "footnote");
      else if (/^word\/endnotes\.xml$/i.test(partPath)) auxCandidates.set(partPath, "endnote");
      else if (/^word\/comments\.xml$/i.test(partPath)) auxCandidates.set(partPath, "comment");
    }

    const extractAuxiliaryPart = (partPath: string, section: DirectAuxSection): void => {
      checkCancelled();
      const entry = getPackageEntry(pkg, partPath);
      if (!entry) {
        return;
      }
      const xml = parseSafeXml(entry.buffer, entry.path, cfg.maxXmlBytes);
      const kind: SourceAuxiliaryContentKind = section;

      if (section === "comment") {
        for (const cEl of getElementsByLocalName(xml.documentElement, "comment")) {
          const cid = getAttrByLocalName(cEl, "id") ?? "0";
          const author = getAttrByLocalName(cEl, "author")?.trim();
          const lines = getElementsByLocalName(cEl, "p")
            .map((p) => extractParagraphRunText(p))
            .filter((t) => t.length > 0);
          if (lines.length === 0) continue;
          const text = author ? `${author}: ${lines.join("\n")}` : lines.join("\n");
          recordExtractedBudget(text.length);
          auxiliaryContent.push({
            id: randomUUID(),
            kind,
            text,
            origin: "native",
            provenance: {
              kind: "docx",
              granularity: "structural-element",
              section,
              elementId: `docx:comment[id=${cid}]`,
              sourcePart: entry.path,
            },
          });
        }
        return;
      }

      if (section === "footnote" || section === "endnote") {
        for (const noteEl of getElementsByLocalName(xml.documentElement, section)) {
          const nid = getAttrByLocalName(noteEl, "id") ?? "0";
          const noteType = (getAttrByLocalName(noteEl, "type") ?? "").toLowerCase();
          if (
            noteType === "separator" ||
            noteType === "continuationseparator" ||
            nid === "-1" ||
            nid === "0"
          ) {
            continue;
          }
          const lines = getElementsByLocalName(noteEl, "p")
            .map((p) => extractParagraphRunText(p))
            .filter((t) => t.length > 0);
          if (lines.length === 0) continue;
          const text = lines.join("\n");
          recordExtractedBudget(text.length);
          auxiliaryContent.push({
            id: randomUUID(),
            kind,
            text,
            origin: "native",
            provenance: {
              kind: "docx",
              granularity: "structural-element",
              section,
              elementId: `docx:${section}[id=${nid}]`,
              sourcePart: entry.path,
            },
          });
        }
        return;
      }

      const baseName = path.posix.basename(entry.path);
      const pEls = getElementsByLocalName(xml.documentElement, "p");
      for (let xmlIdx = 0; xmlIdx < pEls.length; xmlIdx += 1) {
        const text = extractParagraphRunText(pEls[xmlIdx]!);
        if (text.length === 0) continue;
        recordExtractedBudget(text.length);
        auxiliaryContent.push({
          id: randomUUID(),
          kind,
          text,
          origin: "native",
          provenance: {
            kind: "docx",
            granularity: "structural-element",
            section,
            elementId: `docx:${section}[${baseName}]/p[${xmlIdx + 1}]`,
            sourcePart: entry.path,
          },
        });
      }
    };

    for (const [partPath, section] of [...auxCandidates.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      extractAuxiliaryPart(partPath, section);
    }

    // 6. Finalize canonical ExtractionStatus truth table
    let status: SourceDocument["status"];
    if (segments.length === 0) {
      status = "unusable";
      if (!warnings.some((w) => w.code === "NO_USABLE_TEXT")) {
        addWarning(
          "NO_USABLE_TEXT",
          "No usable instructional body text, tables, or equations were recovered from this DOCX document.",
        );
      }
    } else if (warnings.length === 0 && unresolvedVisuals.length === 0) {
      status = "ready";
    } else {
      status = "partial";
    }

    return SourceDocumentSchema.parse({
      id: randomUUID(),
      fileName: input.fileName,
      format: "docx",
      status,
      segments,
      warnings,
      ingestion: {
        version: SOURCE_INGESTION_SCHEMA_VERSION,
        segmentEvidence,
        visualAssets: [],
        auxiliaryContent,
        unresolvedVisuals,
      },
    });
  } finally {
    pkg.entries.clear();
    pkg.lowerPathToActualPath.clear();
  }
}
