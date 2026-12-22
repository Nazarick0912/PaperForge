import {
  CourseResponseSchema,
  CoursesResponseSchema,
  DeleteResponseSchema,
  sessionRequest,
  type CourseInput,
  type CoursePatch,
} from "./overhaul-contracts";

const COURSES_PATH = "/api/v1/courses";

export function listCourses(signal?: AbortSignal) {
  return sessionRequest({ path: COURSES_PATH, schema: CoursesResponseSchema, signal });
}

export function createCourse(input: CourseInput, signal?: AbortSignal) {
  return sessionRequest({
    path: COURSES_PATH,
    method: "POST",
    body: input,
    schema: CourseResponseSchema,
    signal,
  });
}

export function updateCourse(id: string, patch: CoursePatch, signal?: AbortSignal) {
  return sessionRequest({
    path: `${COURSES_PATH}/${encodeURIComponent(id)}`,
    method: "PATCH",
    body: patch,
    schema: CourseResponseSchema,
    signal,
  });
}

export function deleteCourse(id: string, signal?: AbortSignal) {
  return sessionRequest({
    path: `${COURSES_PATH}/${encodeURIComponent(id)}`,
    method: "DELETE",
    schema: DeleteResponseSchema(id),
    signal,
  });
}
