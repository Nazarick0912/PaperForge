import {
  CourseCreateSchema,
  CourseListResponseSchema,
  CourseResponseSchema,
  CourseSchema,
  CourseUpdateSchema,
  DeletedResponseSchema,
} from "@paperforge/shared";
import { Hono, type Context } from "hono";
import {
  DuplicateCourseCodeError,
  type createAccountRepositories,
} from "../infrastructure/database/accounts.js";
import { createErrorResponse } from "../middleware/errors.js";
import { readJsonRequest } from "../middleware/json.js";

const missing = (c: Context) => createErrorResponse(c, 404, "NOT_FOUND", "Course not found.");
const invalidId = (c: Context) =>
  createErrorResponse(c, 400, "VALIDATION_ERROR", "Invalid course ID.");
function handleCourseWriteError(c: Context, error: unknown) {
  if (error instanceof DuplicateCourseCodeError) {
    return createErrorResponse(c, 409, "HTTP_ERROR", "A course with this code already exists.");
  }
  throw error;
}

export function createCourseRoutes(
  courses: ReturnType<typeof createAccountRepositories>["courses"],
) {
  const routes = new Hono();
  routes.get("/", (c) => c.json(CourseListResponseSchema.parse({ courses: courses.list() })));
  routes.post("/", async (c) => {
    const body = await readJsonRequest(c, CourseCreateSchema, "Invalid course details.");
    if (body.response) return body.response;
    try {
      return c.json(CourseResponseSchema.parse({ course: courses.create(body.data) }), 201);
    } catch (error) {
      return handleCourseWriteError(c, error);
    }
  });
  routes.patch("/:courseId", async (c) => {
    const id = CourseSchema.shape.id.safeParse(c.req.param("courseId"));
    if (!id.success) return invalidId(c);
    const body = await readJsonRequest(c, CourseUpdateSchema, "Invalid course details.");
    if (body.response) return body.response;
    try {
      const course = courses.update(id.data.toLowerCase(), body.data);
      return course ? c.json(CourseResponseSchema.parse({ course })) : missing(c);
    } catch (error) {
      return handleCourseWriteError(c, error);
    }
  });
  routes.delete("/:courseId", (c) => {
    const id = CourseSchema.shape.id.safeParse(c.req.param("courseId"));
    if (!id.success) return invalidId(c);
    return courses.delete(id.data.toLowerCase())
      ? c.json(DeletedResponseSchema.parse({ deleted: true, id: id.data }))
      : missing(c);
  });
  return routes;
}
