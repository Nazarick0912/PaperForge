// The denominator is a paper total, not a divisor. Require independent
// corroboration before using a trailing fraction for either layout or grading.
export function fractionMark(line: string) {
  const match = /(?:^|\s)(\(\s*(\d{1,6}(?:\.\d{1,2})?)\s*\/\s*(\d{1,3})\s*\))$/.exec(line);
  if (!match) return;
  const numerator = Number(match[2]);
  const denominator = Number(match[3]);
  if (denominator < 10 || !numerator || numerator > denominator) return;
  const prefix = line.slice(0, match.index).trimEnd();
  if (
    /[=+*/×÷−^-]$|\b(?:calculate|simplify|evaluate|compute|solve|fraction|ratio|date|dated|on|tarikh|nisbah|permudahkan|hitung)\s*:?$/i.test(
      prefix,
    )
  )
    return;
  return { token: match[1]!, numerator: match[2]!, denominator };
}

export function confirmedFractions(lines: Iterable<string>) {
  const counts = new Map<number, number>();
  const totals = new Set<number>();
  for (const line of lines) {
    const total = line.match(
      /^(?:(?:paper|exam|examination|required)\s+)?(?:total(?:\s+marks?)?|jumlah(?:\s+markah)?)\s*[:=-]?\s*(\d{1,3})\b(?!\.\d)/i,
    );
    if (total) totals.add(Number(total[1]));
    const mark = fractionMark(line);
    if (mark) counts.set(mark.denominator, (counts.get(mark.denominator) ?? 0) + 1);
  }
  for (const [n, count] of counts) if (count < 2 && !totals.has(n)) counts.delete(n);
  return counts;
}
