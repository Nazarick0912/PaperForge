import { apiRequest, type ApiRequestOptions, type ResponseSchema } from "./client";

type ParseResult<T> = ReturnType<ResponseSchema<T>["safeParse"]>;
type Parsed<S> = S extends ResponseSchema<infer T> ? T : never;
type Fields = Record<string, ResponseSchema<unknown>>;
type ObjectData<F extends Fields> = {
  [K in keyof F as F[K] extends { optional: true } ? never : K]: Parsed<F[K]>;
} & {
  [K in keyof F as F[K] extends { optional: true } ? K : never]?: Exclude<Parsed<F[K]>, undefined>;
};

const invalid = { success: false } as const;

function valid<T>(data: T): ParseResult<T> {
  return { success: true, data };
}

function schema<T>(parse: (data: unknown) => ParseResult<T>): ResponseSchema<T> {
  return { safeParse: parse };
}

const string = schema((data) => (typeof data === "string" ? valid(data) : invalid));
const boolean = schema((data) => (typeof data === "boolean" ? valid(data) : invalid));
const number = schema((data) =>
  typeof data === "number" && Number.isFinite(data) ? valid(data) : invalid,
);

function literal<const T extends string | boolean>(...values: T[]): ResponseSchema<T> {
  return schema((data) => {
    const match = values.find((value) => value === data);
    return match === undefined ? invalid : valid(match);
  });
}

function nullable<T>(inner: ResponseSchema<T>): ResponseSchema<T | null> {
  return schema((data) => (data === null ? valid(null) : inner.safeParse(data)));
}

function optional<T>(inner: ResponseSchema<T>) {
  return {
    ...schema((data) => (data === undefined ? valid(undefined) : inner.safeParse(data))),
    optional: true as const,
  };
}

function array<T>(inner: ResponseSchema<T>): ResponseSchema<T[]> {
  return schema((data) => {
    if (!Array.isArray(data)) return invalid;
    const items: T[] = [];
    for (const item of data) {
      const parsed = inner.safeParse(item);
      if (!parsed.success) return invalid;
      items.push(parsed.data);
    }
    return valid(items);
  });
}

function object<F extends Fields>(fields: F): ResponseSchema<ObjectData<F>> {
  return schema((data) => {
    if (typeof data !== "object" || data === null || Array.isArray(data)) return invalid;
    const input = data as Record<string, unknown>;
    const entries: [string, unknown][] = [];
    for (const [key, field] of Object.entries(fields)) {
      const parsed = field.safeParse(Object.hasOwn(input, key) ? input[key] : undefined);
      if (!parsed.success) return invalid;
      if (parsed.data !== undefined) entries.push([key, parsed.data]);
    }
    return valid(Object.fromEntries(entries) as ObjectData<F>);
  });
}

function envelope<T>(key: string, inner: ResponseSchema<T>): ResponseSchema<T> {
  return schema((data) => {
    if (
      typeof data !== "object" ||
      data === null ||
      Array.isArray(data) ||
      !Object.hasOwn(data, key)
    ) {
      return invalid;
    }
    return inner.safeParse((data as Record<string, unknown>)[key]);
  });
}

export const UserRoleSchema = literal("educator", "admin");
export type UserRole = Parsed<typeof UserRoleSchema>;

const authUserFields = {
  id: string,
  email: string,
  displayName: string,
  role: UserRoleSchema,
  disabled: boolean,
  createdAt: string,
  updatedAt: string,
};
export const AuthUserSchema = object(authUserFields);
export type AuthUser = Parsed<typeof AuthUserSchema>;
export const AuthUserResponseSchema = envelope("user", AuthUserSchema);

export const DevAccountSchema = object({
  label: string,
  role: UserRoleSchema,
  email: string,
  password: string,
});
export type DevAccount = Parsed<typeof DevAccountSchema>;

export const AuthConfigSchema = object({
  devQuickFillEnabled: boolean,
  devAccounts: array(DevAccountSchema),
});
export type AuthConfig = Parsed<typeof AuthConfigSchema>;
export const LogoutResponseSchema = object({ ok: literal(true) });

const resourceCounts = {
  courses: number,
  sources: number,
  assessments: number,
  slideDecks: number,
};
export const AdminUserSummarySchema = object({
  ...authUserFields,
  counts: object(resourceCounts),
});
export type AdminUserSummary = Parsed<typeof AdminUserSummarySchema>;
export const AdminUsersResponseSchema = envelope("users", array(AdminUserSummarySchema));
export const AdminUserResponseSchema = envelope(
  "user",
  object({ ...authUserFields, counts: optional(object(resourceCounts)) }),
);

export const AdminUserPatchSchema = object({
  role: optional(UserRoleSchema),
  disabled: optional(boolean),
  displayName: optional(string),
});
export type AdminUserPatch = Parsed<typeof AdminUserPatchSchema>;

const nullableString = nullable(string);

export const AdminDiagnosticsSchema = object({
  status: literal("ok"),
  nodeEnv: string,
  aiProvider: string,
  aiModel: nullableString,
  aiBaseUrl: nullableString,
  visionMode: string,
  databaseSchemaVersion: number,
  counts: object({
    users: number,
    educators: number,
    admins: number,
    ...resourceCounts,
  }),
});
export type AdminDiagnostics = Parsed<typeof AdminDiagnosticsSchema>;

const courseFields = { code: string, title: string };
const courseDescription = schema((data) => nullableString.safeParse(data ?? null));
export const CourseSchema = object({
  id: string,
  ...courseFields,
  description: courseDescription,
  createdAt: string,
  updatedAt: string,
});
export type Course = Parsed<typeof CourseSchema>;
export const CourseResponseSchema = envelope("course", CourseSchema);
export const CoursesResponseSchema = envelope("courses", array(CourseSchema));

export const CourseInputSchema = object({
  ...courseFields,
  description: optional(nullableString),
});
export type CourseInput = Parsed<typeof CourseInputSchema>;

export const CoursePatchSchema = object({
  code: optional(string),
  title: optional(string),
  description: optional(nullableString),
});
export type CoursePatch = Parsed<typeof CoursePatchSchema>;

export const SlideDeckSummarySchema = object({
  id: string,
  title: string,
  courseCode: nullableString,
  status: string,
  slideCount: number,
  themeId: string,
  createdAt: nullableString,
  updatedAt: nullableString,
});
export type SlideDeckSummary = Parsed<typeof SlideDeckSummarySchema>;
export const SlideDecksResponseSchema = envelope("decks", array(SlideDeckSummarySchema));

export const SourceMetadataPatchSchema = object({
  courseCode: optional(nullableString),
  title: optional(string),
  category: optional(nullableString),
});
export type SourceMetadataPatch = Parsed<typeof SourceMetadataPatchSchema>;

export const SourceMetadataSchema = object({
  id: string,
  title: optional(nullableString),
  courseCode: optional(nullableString),
  category: optional(nullableString),
});
export type SourceMetadata = Parsed<typeof SourceMetadataSchema>;
export const SourceMetadataResponseSchema = envelope("source", SourceMetadataSchema);

export const RewriteRequestSchema = object({
  instruction: string,
  selectedSourceIds: optional(array(string)),
});
export type RewriteRequest = Parsed<typeof RewriteRequestSchema>;

export interface QuestionRewrite<Q> {
  questionId: string;
  originalQuestion: Q;
  proposedQuestion: Q;
  provider: string;
  modelId: string | null;
}

export function QuestionRewriteSchema<Q>(
  question: ResponseSchema<Q>,
): ResponseSchema<QuestionRewrite<Q>> {
  return object({
    questionId: string,
    originalQuestion: question,
    proposedQuestion: question,
    provider: string,
    modelId: nullableString,
  });
}

export function withMatchingId<T>(
  inner: ResponseSchema<T>,
  getId: (data: T) => string,
  expectedId: string,
): ResponseSchema<T> {
  return schema((data) => {
    const parsed = inner.safeParse(data);
    return parsed.success && getId(parsed.data) === expectedId ? parsed : invalid;
  });
}

const deletionSchema = object({ deleted: literal(true), id: string });

export function DeleteResponseSchema(id: string) {
  return withMatchingId(deletionSchema, (result) => result.id, id);
}

export function sessionRequest<T>(options: Omit<ApiRequestOptions<T>, "fetcher">): Promise<T> {
  return apiRequest({
    ...options,
    fetcher: (input, init) => globalThis.fetch(input, { ...init, credentials: "same-origin" }),
  });
}
