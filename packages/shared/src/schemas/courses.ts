import { z } from "zod";

export const CourseCodeSchema = z.string().trim().min(1).max(32);

export const CourseSchema = z.strictObject({
  id: z.uuidv4(),
  code: CourseCodeSchema,
  title: z.string().trim().min(1).max(160),
  description: z.string().max(2000),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const CourseCreateSchema = CourseSchema.pick({ code: true, title: true }).extend({
  description: CourseSchema.shape.description
    .nullable()
    .transform((description) => description ?? "")
    .optional(),
});

export const CourseUpdateSchema = CourseCreateSchema.partial().refine(
  ({ code, title, description }) =>
    code !== undefined || title !== undefined || description !== undefined,
  "Provide at least one course field to update",
);

export const CourseListResponseSchema = z.strictObject({ courses: z.array(CourseSchema) });
export const CourseResponseSchema = z.strictObject({ course: CourseSchema });

export type CourseCode = z.infer<typeof CourseCodeSchema>;
export type Course = z.infer<typeof CourseSchema>;
export type CourseCreate = z.infer<typeof CourseCreateSchema>;
export type CourseUpdate = z.infer<typeof CourseUpdateSchema>;
export type CourseListResponse = z.infer<typeof CourseListResponseSchema>;
export type CourseResponse = z.infer<typeof CourseResponseSchema>;
