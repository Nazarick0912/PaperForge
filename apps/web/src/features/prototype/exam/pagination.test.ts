import { expect, it } from "vitest";
import { paginate } from "./pagination";
it("keeps the whole first task with its heading and breaks only between siblings", () => {
  const pages = paginate([{ height: 35 }, { height: 190, parts: [75, 110, 130] }], 100);
  expect(pages).toEqual([
    [{ index: 0, height: 35, offset: 0 }],
    [{ index: 1, height: 75, offset: 0 }],
    [{ index: 1, height: 55, offset: 75 }],
    [{ index: 1, height: 60, offset: 130 }],
  ]);
});
it("preserves white space and oversize offsets without moving the next atom", () => {
  const pages = paginate(
    [{ height: 80 }, { height: 215, parts: [135], breaks: [72, 94, 123, 135, 167] }],
    100,
  );
  expect(pages.map((page) => page.map((s) => [s.offset, s.height]))).toEqual([
    [[0, 80]],
    [[0, 94]],
    [[94, 41]],
    [[135, 80]],
  ]);
});
