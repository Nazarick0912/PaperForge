import { expect, it } from "vitest";

import { resolveReturnPath } from "./return-path";

it("preserves a local path and its optional query and fragment", () => {
  expect(resolveReturnPath({ from: { pathname: "/exam" } })).toBe("/exam");
  expect(
    resolveReturnPath({ from: { pathname: "/editor/abc", search: "?mode=edit", hash: "#q2" } }),
  ).toBe("/editor/abc?mode=edit#q2");
});

it.each([
  null,
  {},
  { from: "https://example.test" },
  { from: null },
  { from: { pathname: 4 } },
  { from: { pathname: "/exam", search: 5 } },
  { from: { pathname: "/", hash: "/other" } },
  { from: { pathname: "/exam", search: "?q=\\" } },
])("falls back for malformed state %j", (state) => {
  expect(resolveReturnPath(state)).toBe("/");
});

it.each([
  "//example.test",
  "https://example.test",
  "relative",
  "/\\example.test",
  "/\t/example.test",
  "/login",
  "/register",
  "/Register/",
  "/%6cogin",
  "/a/..//example.test",
  "/%5cother",
  "/login?next=/editor",
])("refuses unsafe or looping path %j", (pathname) => {
  expect(resolveReturnPath({ from: { pathname, search: "?a=b", hash: "#c" } })).toBe("/");
});
