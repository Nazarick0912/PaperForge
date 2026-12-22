export const pageHeight = 976;
export interface Measurement {
  height: number;
  heading?: boolean;
  breaks?: number[];
  parts?: number[];
  answers?: { top: number; bottom: number; lines: number; lineHeight: number }[];
}
export interface Slice {
  index: number;
  offset: number;
  height: number;
  extraLines?: number[];
}

export function paginate(blocks: Measurement[], limit = pageHeight) {
  const pages: Slice[][] = [];
  let page: Slice[] = [];
  let space = limit;
  function advance() {
    if (page.length) pages.push(page);
    page = [];
    space = limit;
  }
  function place(index: number, offset: number, end: number) {
    const height = end - offset;
    const last = page.at(-1);
    if (last?.index === index) last.height += height;
    else page.push({ index, offset, height });
    space -= height;
  }
  blocks.forEach(({ height, heading, breaks, parts = [] }, index) => {
    const next = blocks[index + 1];
    // A heading travels with the stem, figure and entire first response.
    const following = heading && next ? (next.parts?.[0] ?? next.height) : 0;
    if (following && height + following > space) advance();
    let offset = 0;
    for (const end of [...parts, height]) {
      const previous = page.at(-1);
      const attached = previous && blocks[previous.index]!.heading;
      if (space <= 0 || (end - offset > space && !attached)) advance();
      // Only an individual response taller than a page needs a line break.
      while (end - offset > space) {
        const cut =
          breaks?.filter((b) => b > offset && b <= offset + space).at(-1) ?? offset + space;
        place(index, offset, cut);
        offset = cut;
        advance();
      }
      if (end > offset) place(index, offset, end);
      offset = end;
    }
  });
  advance();
  return pages;
}

export function fillAnswerSpace(pages: Slice[][], blocks: Measurement[], limit = pageHeight) {
  return pages.map((page, i) => {
    if (i === pages.length - 1) return page;
    let space = limit - page.reduce((sum, slice) => sum + slice.height, 0);
    const slices = page.map((slice) => ({ ...slice, extraLines: [] as number[] }));
    const answers = slices.flatMap((slice) =>
      (blocks[slice.index]?.answers ?? []).flatMap((answer, index) =>
        answer.top >= slice.offset && answer.bottom <= slice.offset + slice.height
          ? [{ ...answer, index, slice, added: 0 }]
          : [],
      ),
    );
    let added: boolean;
    do {
      added = false;
      for (const answer of answers) {
        const { lineHeight, lines, index, slice } = answer;
        if (space < lineHeight || answer.added >= Math.floor(lines / 2)) continue;
        slice.extraLines[index] = ++answer.added;
        slice.height += lineHeight;
        space -= lineHeight;
        added = true;
      }
    } while (added);
    return slices;
  });
}

// Only oversized questions need line-level measurement. Never cut through a
// line of type, an equation or an illustration when a break falls inside it.
function lineBreaks(el: Element) {
  const top = el.getBoundingClientRect().top;
  const rects: DOMRect[] = [];
  function collect(node: Node) {
    if (node instanceof Element && node.matches("svg,.katex,.ex-lines>div")) {
      rects.push(node.getBoundingClientRect());
    } else if (node.nodeType === Node.TEXT_NODE) {
      const range = document.createRange();
      range.selectNodeContents(node);
      rects.push(...range.getClientRects());
    } else node.childNodes.forEach(collect);
  }
  collect(el);
  const breaks: number[] = [];
  let bottom = top;
  for (const r of rects.sort((a, b) => a.top - b.top)) {
    if (r.top >= bottom && bottom > top) breaks.push((bottom + r.top) / 2 - top);
    bottom = Math.max(bottom, r.bottom);
  }
  return breaks;
}
export function measure(el: Element): Measurement {
  const bounds = el.getBoundingClientRect();
  const height = bounds.height;
  return {
    height,
    heading: el.hasAttribute("data-heading"),
    answers: Array.from(el.querySelectorAll(".ex-lines"), (answer) => {
      const rect = answer.getBoundingClientRect();
      return {
        top: rect.top - bounds.top,
        bottom: rect.bottom - bounds.top,
        lines: answer.children.length,
        lineHeight: answer.firstElementChild?.getBoundingClientRect().height ?? 0,
      };
    }),
    parts: Array.from(el.querySelectorAll(".ex-part"))
      .slice(1)
      .map((part) => {
        // Clip within the gap so print rounding can't expose the preceding answer rule.
        const gap = Number.parseFloat(getComputedStyle(part).paddingTop) || 0;
        return part.getBoundingClientRect().top - bounds.top + gap / 2;
      }),
    breaks:
      height > pageHeight ||
      (el.previousElementSibling?.hasAttribute("data-heading") &&
        height + el.previousElementSibling.getBoundingClientRect().height > pageHeight)
        ? lineBreaks(el)
        : undefined,
  };
}
