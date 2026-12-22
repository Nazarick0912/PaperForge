import { afterEach, expect, it, vi } from "vitest";

import { createCourse, deleteCourse, listCourses, updateCourse } from "./courses";

const id = "course?1";
const input = { code: "CAT304", title: "Software Engineering" };
const patch = { description: null };
const record = {
  id,
  ...input,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
};
const course = { ...record, ...patch };
const deleted = { deleted: true, id };

afterEach(() => vi.unstubAllGlobals());

it.each([
  {
    path: "/api/v1/courses",
    method: "GET",
    call: () => listCourses(),
    response: { courses: [record] },
    expected: [course],
  },
  {
    path: "/api/v1/courses",
    method: "POST",
    call: () => createCourse(input),
    body: input,
    response: { course },
    expected: course,
  },
  {
    path: "/api/v1/courses/course%3F1",
    method: "PATCH",
    call: () => updateCourse(id, patch),
    body: patch,
    response: { course },
    expected: course,
  },
  {
    path: "/api/v1/courses/course%3F1",
    method: "DELETE",
    call: () => deleteCourse(id),
    response: deleted,
    expected: deleted,
  },
])("uses $method $path and parses the response", async (entry) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(entry.response));
  vi.stubGlobal("fetch", fetcher);

  await expect(entry.call()).resolves.toStrictEqual(entry.expected);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    entry.path,
    expect.objectContaining({
      method: entry.method,
      body: JSON.stringify(entry.body),
      credentials: "same-origin",
      redirect: "error",
    }),
  );
});

it("rejects deletion confirmation for another course", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>().mockResolvedValue(Response.json({ deleted: true, id: "another-course" })),
  );
  await expect(deleteCourse(id)).rejects.toMatchObject({ kind: "validation" });
});
