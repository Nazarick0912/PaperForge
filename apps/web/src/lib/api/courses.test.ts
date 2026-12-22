import { afterEach, expect, it, vi } from "vitest";

import { createCourse, deleteCourse, listCourses, updateCourse } from "./courses";

const id = "00000000-0000-4000-8000-000000000001";
const input = { code: "CAT304", title: "Software Engineering" };
const patch = { description: null };
const course = {
  id,
  ...input,
  description: "",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
};
const deleted = { deleted: true, id };

afterEach(() => vi.unstubAllGlobals());

it.each([
  {
    path: "/api/v1/courses",
    method: "GET",
    call: () => listCourses(),
    response: { courses: [course] },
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
    path: `/api/v1/courses/${id}`,
    method: "PATCH",
    call: () => updateCourse(id, patch),
    body: patch,
    response: { course },
    expected: course,
  },
  {
    path: `/api/v1/courses/${id}`,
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
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ deleted: true, id: "00000000-0000-4000-8000-000000000002" }),
      ),
  );
  await expect(deleteCourse(id)).rejects.toMatchObject({ kind: "validation" });
});
