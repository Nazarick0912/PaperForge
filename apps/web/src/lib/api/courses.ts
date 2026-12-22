import {
  CourseCreateSchema,
  CourseListResponseSchema,
  CourseResponseSchema,
  CourseUpdateSchema,
  DeletedResponseSchema,
} from "@paperforge/shared";

import { apiRequest } from "./client";

const COURSES_PATH = "/api/v1/courses";

export async function listCourses(signal?: AbortSignal) {
  const { courses } = await apiRequest({
    path: COURSES_PATH,
    schema: CourseListResponseSchema,
    signal,
  });
  return courses;
}

export async function createCourse(
  input: Parameters<typeof CourseCreateSchema.decode>[0],
  signal?: AbortSignal,
) {
  const { course } = await apiRequest({
    path: COURSES_PATH,
    method: "POST",
    body: input,
    schema: CourseResponseSchema,
    signal,
  });
  return course;
}

export async function updateCourse(
  id: string,
  patch: Parameters<typeof CourseUpdateSchema.decode>[0],
  signal?: AbortSignal,
) {
  const { course } = await apiRequest({
    path: `${COURSES_PATH}/${encodeURIComponent(id)}`,
    method: "PATCH",
    body: patch,
    schema: CourseResponseSchema,
    signal,
  });
  return course;
}

export function deleteCourse(id: string, signal?: AbortSignal) {
  return apiRequest({
    path: `${COURSES_PATH}/${encodeURIComponent(id)}`,
    method: "DELETE",
    schema: DeletedResponseSchema.refine((result) => result.id.toLowerCase() === id.toLowerCase()),
    signal,
  });
}
