export const pageHeight = 948;
export interface Measurement {
  height: number;
  breaks?: number[];
  parts?: number[];
}
export interface Slice {
  index: number;
  offset: number;
  height: number;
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
  blocks.forEach(({ height, breaks, parts = [] }, index) => {
    let offset = 0;
    for (const end of [...parts, height]) {
      if (end - offset > space) advance();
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

// Only oversized questions need line-level measurement. Never cut through a
// line of type, an equation or an illustration when a break falls inside it.
function lineBreaks(el: Element) {
  const top = el.getBoundingClientRect().top;
  const rects: DOMRect[] = [];
  function collect(node: Node) {
    if (node instanceof Element && node.matches("svg,.katex,tr")) {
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
    parts: Array.from(el.querySelectorAll("[data-break]")).map((part) => {
      // Clip within the gap so print rounding can't expose the preceding text.
      const gap = Number.parseFloat(getComputedStyle(part).paddingTop) || 0;
      return part.getBoundingClientRect().top - bounds.top + gap / 2;
    }),
    breaks: height > pageHeight ? lineBreaks(el) : undefined,
  };
}
