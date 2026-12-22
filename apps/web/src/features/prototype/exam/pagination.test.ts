import { expect, it } from "vitest";
import { fillAnswerSpace, paginate, type Measurement } from "./pagination";

it("shares spare space among complete answers at the original spacing", () => {
  const blocks: Measurement[] = [
    {
      height: 70,
      answers: [
        { top: 0, bottom: 30, lines: 3, lineHeight: 10 },
        { top: 30, bottom: 70, lines: 4, lineHeight: 10 },
      ],
    },
    { height: 90, answers: [{ top: 30, bottom: 90, lines: 6, lineHeight: 10 }] },
  ];
  const pages = paginate(blocks, 95);
  const filled = fillAnswerSpace(pages, blocks, 95);
  expect(filled).toEqual([[{ index: 0, offset: 0, height: 90, extraLines: [1, 1] }], pages[1]]);
  expect(pages[0]?.[0]?.height).toBe(70);
  expect(fillAnswerSpace(paginate(blocks, 155), blocks, 155)[0]?.[0]?.extraLines).toEqual([1, 2]);
});

it("keeps clipped responses and continuation offsets intact", () => {
  const blocks: Measurement[] = [
    {
      height: 170,
      parts: [130],
      breaks: [80],
      answers: [
        { top: 20, bottom: 120, lines: 10, lineHeight: 10 },
        { top: 140, bottom: 170, lines: 3, lineHeight: 10 },
      ],
    },
    { height: 100 },
  ];
  const pages = paginate(blocks, 100);
  const filled = fillAnswerSpace(pages, blocks, 100);
  expect(filled.map((page) => page.map(({ offset }) => offset))).toEqual([[0], [80], [0]]);
  expect(filled.map((page) => page.map(({ height }) => height))).toEqual([[80], [100], [100]]);
  expect(filled[1]?.[0]?.extraLines).toMatchObject([undefined, 1]);
});
