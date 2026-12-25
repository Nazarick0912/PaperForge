import { parseMarkUnits } from "@paperforge/shared";
import { allocationValue, citedSignals, sectionKey } from "./blueprint-signals.js";
import { confirmedFractions } from "./fraction-marks.js";
import type { BlueprintEvidenceAliasRecord as Citation } from "./gemini-blueprint-prompt.js";
import type { StructuralEntry } from "./structural-evidence.js";

interface Allocation {
  units: number;
  text: string;
  record: Citation;
  used: boolean;
}

function entries(record: Citation): StructuralEntry[] {
  if (!record.isSupplemental) return [record.entry];
  const { entry, segmentId: id, position } = record;
  const wrap = (text: string) => ({ position, breakBefore: true, segment: { id, text } });
  if (entry.kind === "recovered-text") return [wrap(entry.recoveredText)];
  const columns = new Set(
    entry.table.cells
      .filter(
        (cell) =>
          cell.role === "header" &&
          cell.content.state === "text" &&
          /^[[(]?(?:marks?(?:\(s\))?|markah|marks?\s+allocated|mark\s+allocation)[\])]?$/i.test(
            cell.content.text.trim(),
          ),
      )
      .map((cell) => cell.column),
  );
  return entry.table.cells.flatMap(({ column, content }) => {
    if (content.state !== "text") return [];
    const text = content.text.trim();
    return [wrap(columns.has(column) && /^\d+(?:\.\d+)?$/.test(text) ? text + " marks" : text)];
  });
}

// Every printed occurrence belongs to one inventory, including those cited by both a
// subtotal and a leaf. Only explicit per-question rules can be used repeatedly.
export function indexPrintedMarks(
  records: Iterable<Citation>,
  onSupplemental: (targetId: string, segmentId: string) => void,
) {
  const source = [...records]
    .sort((a, b) => a.position - b.position)
    .map((record) => ({ record, parts: entries(record) }));
  const fractions = confirmedFractions(
    source.flatMap(({ parts }) =>
      parts.flatMap(({ segment }) => segment.text.split(/\r?\n/).map((line) => line.trim())),
    ),
  );
  const printed = new Set<number>();
  const rules = new Map<string | undefined, Map<number, Citation>>();
  let section: string | undefined;
  const spans = source.map(({ record, parts }) => {
    const marks: Allocation[] = [];
    let boundary = false;
    for (const part of parts) {
      const text = part.segment.text;
      if (/^\s*(section|part)\s+\w+\b/i.test(text)) section = sectionKey(text);
      if (
        /^\s*(?:section\b|part\b|(?:question|q)\s*\.?\s*\d+|\d+[.)]|\([a-z]{1,5}\)|[a-z][.)]\s)/i.test(
          text,
        )
      )
        boundary = true;
      const rule = text.match(
        /(?:\beach\s+question\s+(?:carries|is worth|has)\s+|\d+\s*[x×]\s*)(\d+(?:\.\d+)?)\s*marks?\b|(\d+(?:\.\d+)?)\s*marks?\s+each\b/i,
      );
      const each = rule && parseMarkUnits((rule[1] ?? rule[2])!);
      if (each) {
        printed.add(each);
        const values = rules.get(section) ?? new Map<number, Citation>();
        rules.set(section, values.set(each, record));
      }
      for (const signal of citedSignals(part, fractions)) {
        const raw = signal.kind === "allocation" ? allocationValue(signal.text) : signal.marks;
        const units = raw ? parseMarkUnits(raw) : null;
        if (units === null || units === each) continue;
        printed.add(units);
        marks.push({ units, text, record, used: false });
      }
    }
    return { record, section, boundary, marks };
  });
  const positions = new Map(spans.map(({ record }, i) => [record.alias, i]));

  function claim(
    targetId: string,
    units: number,
    citations: Citation[],
    parents: Citation[] = [],
    excerpt?: string,
  ) {
    const local: Allocation[] = [];
    for (const citation of citations) {
      const start = positions.get(citation.alias)!;
      local.push(...spans[start]!.marks);
      if (excerpt) continue;
      for (let i = start + 1; i < spans.length && !spans[i]!.boundary; i++)
        local.push(...spans[i]!.marks);
    }
    const matching = local.filter(
      (mark) => mark.units === units && (!excerpt || mark.text.includes(excerpt)),
    );
    // Totals also have a separate verbatim-quotation and ownership check.
    if (excerpt && !matching.length) return "unverified";
    if (!printed.has(units) || (local.length && !matching.length)) return "unsupported";
    const anchor = citations[0] ?? parents[0];
    const key = anchor && spans[positions.get(anchor.alias)!]!.section;
    let evidence = !excerpt && !matching.length ? rules.get(key)?.get(units) : undefined;
    if (!evidence) {
      const candidates = matching.length
        ? matching
        : parents.flatMap((parent) => spans[positions.get(parent.alias)!]!.marks);
      const available = candidates.find((mark) => mark.units === units && !mark.used);
      if (!available) return "doubtful";
      available.used = true;
      evidence = available.record;
    }
    if (evidence.isSupplemental) onSupplemental(targetId, evidence.segmentId);
    return "matched";
  }
  return claim;
}
