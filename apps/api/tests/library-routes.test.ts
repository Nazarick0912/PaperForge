import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  AdminDiagnosticsSchema,
  AdminUserListResponseSchema,
  AdminUserResponseSchema,
  AssessmentListSchema,
  AuthUserResponseSchema,
  CourseListResponseSchema,
  CourseResponseSchema,
  DocumentMetadataResponseSchema,
  IngestionJobSchema,
  SlideDeckListResponseSchema,
  SOURCE_ASSIGNMENT_LIMIT,
  SourceAssignmentResponseSchema,
  SourceListSchema,
  SourceMetadataResponseSchema,
} from "@paperforge/shared";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { createApp } from "../src/app.js";
import { parseEnv } from "../src/config/env.js";
import {
  CURRENT_DATABASE_SCHEMA_VERSION,
  openLocalPersistence,
  runAsOwner,
} from "../src/infrastructure/database/index.js";
import { createIngestionRuntime } from "../src/ingestion-runtime.js";
import { createSlideGeneration } from "../src/services/ai/slide-generation.js";
import { createAuthService, hashPassword } from "../src/services/auth.js";
import {
  extractNativeDocxDocument,
  extractNativePptxDocument,
} from "../src/services/documents/index.js";
import { SupervisedNativeOfficeExtractor } from "../src/services/documents/office/supervisor.js";
import { SupervisedNativePdfExtractor } from "../src/services/documents/pdf/supervisor.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { buildSimpleDocx } from "./helpers/synthetic-docx.js";
import { buildSyntheticPdf } from "./helpers/synthetic-pdf.js";
import { buildSimplePptx } from "./helpers/synthetic-pptx.js";

const host = "127.0.0.1:3000";
const origin = "http://" + host;
const adminEmail = "library-admin@example.test";
const adminPassword = "synthetic-admin-password";
const educatorPassword = "synthetic-educator-password";
const env = parseEnv({
  NODE_ENV: "test",
  AI_PROVIDER: "openai-compatible",
  AI_MODEL: "library-model",
  AI_BASE_URL: "http://127.0.0.1:1234/v1",
  AI_API_KEY: "synthetic-model-secret",
  GEMINI_API_KEY: "synthetic-vision-secret",
  PAPERFORGE_VISION_MODE: "openai-compatible",
  PAPERFORGE_ADMIN_EMAIL: adminEmail,
  PAPERFORGE_ADMIN_PASSWORD: adminPassword,
  PAPERFORGE_DEV_EDUCATOR_PASSWORD: educatorPassword,
});
const slideIntent = { "X-PaperForge-Intent": "slide-authoring" };
const assessmentIntent = { "X-PaperForge-Intent": "assessment-editor" };
const ingestionIntent = { "X-PaperForge-Intent": "ingestion" };
const newCourse = { code: "CS101", title: "Computing", description: null };
const fixtures = createServiceFixtures();
const deck = fixtures.slides.deck;
const assessment = fixtures.exam.assessment;
const source = fixtures.sources.instructional;
const versions = { createdAt: expect.any(String), updatedAt: expect.any(String) };

let root: string;
let local: ReturnType<typeof openLocalPersistence>;
let jobs: ReturnType<typeof createIngestionRuntime>["jobs"];
let app: ReturnType<typeof createApp>;
let generation: ReturnType<typeof createSlideGeneration>;
let alice: Awaited<ReturnType<typeof signIn>>;
let bob: Awaited<ReturnType<typeof signIn>>;
let admin: Awaited<ReturnType<typeof signIn>>;

async function send(
  method: string,
  route: string,
  cookie?: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
) {
  const headers = new Headers({ host, origin, ...extraHeaders });
  if (cookie) headers.set("cookie", cookie);
  if (body !== undefined && !(body instanceof FormData)) {
    headers.set("content-type", "application/json");
  }
  return app.request(origin + "/api/v1" + route, {
    method,
    headers,
    body: body instanceof FormData ? body : JSON.stringify(body),
  });
}

async function signIn(response: Response, status: number) {
  expect(response.status).toBe(status);
  const { user } = AuthUserResponseSchema.parse(await response.json());
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error("Missing session cookie.");
  return { user, cookie };
}

function register(name: string) {
  return send("POST", "/auth/register", undefined, {
    email: name.toLowerCase() + "@example.test",
    displayName: name,
    password: educatorPassword,
  }).then((response) => signIn(response, 201));
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "pf-library-"));
  local = openLocalPersistence(root);
  const r = local.repositories;
  r.users.create({
    email: adminEmail,
    passwordHash: await hashPassword(adminPassword),
    displayName: "Library Admin",
    role: "admin",
  });
  const ingestion = createIngestionRuntime({
    env,
    local,
    client: {
      provider: "openai-compatible",
      modelId: "library-model",
      generate: async () => {
        throw new Error("Text-only fixtures have no visual inference targets.");
      },
    },
  });
  jobs = ingestion.jobs;
  generation = createSlideGeneration();
  app = createApp(
    {
      ...env,
      AI_BASE_URL:
        "http://private-user:private-pass@127.0.0.1:1234/v1?token=private-query#private-fragment",
    },
    {
      auth: createAuthService(r),
      accounts: r,
      slideDecks: r.slideDecks,
      slideAuthoring: { sources: r.sources, generation },
      assessments: { repository: r.assessments, privateDir: root },
      ingestion: ingestion.routeDependencies,
    },
  );
  [alice, bob, admin] = await Promise.all([
    register("Alice"),
    register("Bob"),
    send("POST", "/auth/login", undefined, {
      email: adminEmail,
      password: adminPassword,
    }).then((response) => signIn(response, 200)),
  ]);
});

afterEach(async () => {
  await jobs.shutdown();
  local.close();
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function createCourse(cookie = alice.cookie, input = newCourse) {
  const response = await send("POST", "/courses", cookie, input);
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return CourseResponseSchema.parse(await response.json()).course;
}

const placeholder = randomUUID();
const adminRoutes = [
  ["GET", "/admin/users"],
  ["PATCH", "/admin/users/" + placeholder, { disabled: true }],
  ["DELETE", "/admin/users/" + placeholder],
  ["GET", "/admin/diagnostics"],
] as const;
const sourcePatchRoutes = [
  ["PATCH", "/sources/" + placeholder, { title: "Lesson" }],
  ["PATCH", "/sources", { ids: [placeholder], courseCode: null }],
] as const;
const newRoutes = [
  ...adminRoutes,
  ["GET", "/courses"],
  ["POST", "/courses", newCourse],
  ["PATCH", "/courses/" + placeholder, { title: "New title" }],
  ["DELETE", "/courses/" + placeholder],
  ["GET", "/slides"],
  ["PATCH", "/slides/" + placeholder, { status: "ready" }],
  ["DELETE", "/slides/" + placeholder],
  ["PATCH", "/assessments/" + placeholder, { status: "ready" }],
  ...sourcePatchRoutes,
] as const;

it("requires a session, admin role where applicable, and local same-origin requests", async () => {
  for (const [method, route, body] of newRoutes) {
    const unsigned = await send(method, route, undefined, body);
    expect(unsigned.status, method + " " + route).toBe(401);
    expect(await unsigned.json()).toMatchObject({ error: { message: "Sign in to continue." } });
    const crossOrigin = await send(method, route, admin.cookie, body, {
      ...(route === "/sources" || route.startsWith("/sources/") ? ingestionIntent : {}),
      origin: "http://other.test",
    });
    expect(crossOrigin.status, method + " " + route).toBe(403);
  }
  for (const [method, route, body] of adminRoutes) {
    expect((await send(method, route, alice.cookie, body)).status).toBe(403);
  }
  const headers = { host, cookie: alice.cookie, "sec-fetch-site": "same-origin" };
  expect(
    (await app.request(origin + "/api/v1/courses/" + placeholder, { method: "DELETE", headers }))
      .status,
  ).toBe(403);
  expect(
    (await send("GET", "/courses", alice.cookie, undefined, { host: "other.test" })).status,
  ).toBe(403);
});

it.each(sourcePatchRoutes)(
  "requires ingestion intent for same-origin %s %s",
  async (method, route, body) => {
    const response = await send(method, route, admin.cookie, body);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { message: "The request lacks permitted local ingestion intent." },
    });
  },
);

it("assigns only owned sources and bounds the whole request", async () => {
  const { sources } = local.repositories;
  const second = { ...source, id: randomUUID() };
  const foreign = { ...source, id: randomUUID() };
  runAsOwner(alice.user.id, () => {
    sources.save(source);
    sources.save(second);
  });
  runAsOwner(bob.user.id, () => sources.save(foreign));
  const assign = (body: unknown) => send("PATCH", "/sources", alice.cookie, body, ingestionIntent);
  const ids = [source.id.toUpperCase(), second.id, foreign.id, randomUUID()];
  const body = { ids, courseCode: "CS101" };
  const limit = Array.from({ length: SOURCE_ASSIGNMENT_LIMIT }, () => randomUUID());
  for (const invalid of [
    { ids },
    { ...body, ids: [] },
    { ...body, ids: ["bad"] },
    { ...body, ids: [...ids, source.id] },
    { ...body, title: "Unexpected" },
    { ...body, ids: [...limit, source.id] },
    { ...body, courseCode: "" },
  ])
    expect((await assign(invalid)).status).toBe(400);
  expect((await assign({ ids: limit, courseCode: "\u0001".repeat(32) })).status).toBe(200);
  expect((await assign({ ...body, extra: "x".repeat(16 * 1024) })).status).toBe(413);
  const response = await assign(body);
  expect(response.status).toBe(200);
  const result = SourceAssignmentResponseSchema.parse(await response.json());
  expect(result.sources.map((row) => row.id).sort()).toEqual([source.id, second.id].sort());
  expect(result.sources.every((row) => row.courseCode === "CS101")).toBe(true);
  expect(runAsOwner(bob.user.id, () => sources.list().sources[0]?.courseCode)).toBeNull();
  expect(
    await (await assign({ ids: [foreign.id, randomUUID()], courseCode: null })).json(),
  ).toEqual({ sources: [] });
  expect((await assign({ ids, courseCode: null })).status).toBe(200);
  expect(
    runAsOwner(alice.user.id, () => sources.list().sources.map((row) => row.courseCode)),
  ).toEqual([null, null]);
});

it("keeps another user's library records private across all item routes and lists", async () => {
  const course = await createCourse();
  const r = local.repositories;
  runAsOwner(alice.user.id, () => {
    local.persistSourceImport(source, Uint8Array.of(1), () => {});
    r.slideDecks.save(deck);
    r.assessments.save(assessment);
  });
  const coursePath = "/courses/" + course.id;
  const deckPath = "/slides/" + deck.id;
  const assessmentPath = "/assessments/" + assessment.id;
  const sourcePath = "/sources/" + source.id;
  for (const [method, route, data, headers] of [
    ["PATCH", coursePath, { title: "Cross-account" }],
    ["DELETE", coursePath],
    ["GET", deckPath],
    ["GET", deckPath + "/export.pptx"],
    ["PUT", deckPath, deck, slideIntent],
    ["PATCH", deckPath, { status: "ready" }],
    ["DELETE", deckPath],
    ["GET", assessmentPath],
    ["PUT", assessmentPath, assessment, assessmentIntent],
    ["PATCH", assessmentPath, { status: "ready" }],
    ["DELETE", assessmentPath, undefined, assessmentIntent],
    ["GET", sourcePath],
    ["PATCH", sourcePath, { status: "ready" }, ingestionIntent],
    ["DELETE", sourcePath, undefined, ingestionIntent],
  ] as const) {
    expect(
      (await send(method, route, bob.cookie, data, headers)).status,
      method + " " + route,
    ).toBe(404);
  }
  for (const [route, body] of [
    ["/courses", { courses: [] }],
    ["/slides", { decks: [] }],
    ["/assessments", []],
    ["/sources", { sources: [] }],
  ] as const) {
    for (const cookie of [bob.cookie, admin.cookie]) {
      const response = await send("GET", route, cookie);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(body);
    }
  }
  expect((await send("GET", "/slides/generation/options", alice.cookie)).status).toBe(200);
});

it("saves and patches metadata, retains omitted values and cascades course renames and deletes", async () => {
  const course = await createCourse();
  expect(course.description).toBe("");
  const coursePath = "/courses/" + course.id;
  const otherCourse = await createCourse(bob.cookie);
  expect(
    (await send("POST", "/courses", alice.cookie, { ...newCourse, code: "cs101" })).status,
  ).toBe(409);
  const distinct = await createCourse(alice.cookie, { ...newCourse, code: "CS102" });
  expect(
    (await send("PATCH", "/courses/" + distinct.id, alice.cookie, { code: "cs101" })).status,
  ).toBe(409);
  runAsOwner(alice.user.id, () => local.repositories.sources.save(source));
  const bobSource = { ...source, id: randomUUID() };
  runAsOwner(bob.user.id, () =>
    local.repositories.sources.save(bobSource, undefined, { courseCode: course.code }),
  );
  const deckPath = "/slides/" + deck.id;
  const assessmentPath = "/assessments/" + assessment.id;

  for (const [url, intent, data] of [
    [deckPath, slideIntent, deck],
    [assessmentPath, assessmentIntent, assessment],
  ] as const) {
    expect((await send("PUT", url, alice.cookie, data)).status).toBe(403);
    expect(
      (await send("PUT", url + "?courseCode=cs101&status=ready", alice.cookie, data, intent))
        .status,
    ).toBe(200);
    expect((await send("PUT", url, alice.cookie, data, intent)).status).toBe(200);
    const saved =
      url === deckPath
        ? SlideDeckListResponseSchema.parse(
            await (await send("GET", "/slides", alice.cookie)).json(),
          ).decks
        : AssessmentListSchema.parse(
            await (await send("GET", "/assessments", alice.cookie)).json(),
          );
    expect(saved).toEqual([
      expect.objectContaining({ id: data.id, courseCode: "cs101", status: "ready" }),
    ]);
    const readMetadata = async (metadata: unknown) => {
      const response = await send("PATCH", url, alice.cookie, metadata);
      expect(response.status).toBe(200);
      return DocumentMetadataResponseSchema.parse(await response.json());
    };
    expect(await readMetadata({ courseCode: "cs102" })).toMatchObject({
      courseCode: "cs102",
      status: "ready",
      ...versions,
    });
    expect(await readMetadata({ status: "draft", courseCode: "cs101" })).toMatchObject({
      courseCode: "cs101",
      status: "draft",
      ...versions,
    });
    expect((await send("PUT", url + "?courseCode=", alice.cookie, data, intent)).status).toBe(200);
    expect(await readMetadata({ status: "draft" })).toMatchObject({
      courseCode: null,
      status: "draft",
    });
    expect(await readMetadata({ courseCode: "cs101", status: "ready" })).toMatchObject({
      courseCode: "cs101",
      status: "ready",
    });
  }
  const sourcePatch = await send(
    "PATCH",
    "/sources/" + source.id,
    alice.cookie,
    {
      title: " Lesson notes ",
      category: "Notes",
      courseCode: "cs101",
      status: "ready",
    },
    ingestionIntent,
  );
  expect(sourcePatch.status).toBe(200);
  expect(SourceMetadataResponseSchema.parse(await sourcePatch.json()).source).toMatchObject({
    id: source.id,
    title: "Lesson notes",
    category: "Notes",
    draftStatus: "ready",
    ...versions,
  });

  async function expectLists(courseCode: string | null) {
    const [decks, assessments, sources] = await Promise.all(
      ["/slides", "/assessments", "/sources"].map(async (route) =>
        (await send("GET", route, alice.cookie)).json(),
      ),
    );
    expect(SlideDeckListResponseSchema.parse(decks).decks).toEqual([
      expect.objectContaining({
        id: deck.id,
        courseCode,
        status: "ready",
        themeId: deck.theme,
        slideCount: deck.sections.flatMap((section) => section.slides).length,
        ...versions,
      }),
    ]);
    expect(AssessmentListSchema.parse(assessments)).toEqual([
      expect.objectContaining({
        id: assessment.id,
        course: courseCode,
        courseCode,
        status: "ready",
        ...versions,
      }),
    ]);
    expect(SourceListSchema.parse(sources).sources).toEqual([
      expect.objectContaining({
        id: source.id,
        courseCode,
        title: "Lesson notes",
        category: "Notes",
        draftStatus: "ready",
        ...versions,
      }),
    ]);
  }
  await expectLists("cs101");
  expect((await send("PATCH", coursePath, alice.cookie, { description: "Overview" })).status).toBe(
    200,
  );
  const renamed = await send("PATCH", coursePath, alice.cookie, {
    code: "CS201",
    description: null,
  });
  expect(CourseResponseSchema.parse(await renamed.json()).course).toMatchObject({
    code: "CS201",
    description: "",
  });
  await expectLists("CS201");
  const upperId = course.id.toUpperCase();
  const deleted = await send("DELETE", "/courses/" + upperId, alice.cookie);
  expect(await deleted.json()).toEqual({ deleted: true, id: upperId });
  expect((await send("DELETE", coursePath, alice.cookie)).status).toBe(404);
  await expectLists(null);
  expect(
    CourseListResponseSchema.parse(await (await send("GET", "/courses", bob.cookie)).json())
      .courses,
  ).toEqual([otherCourse]);
  expect(
    SourceListSchema.parse(await (await send("GET", "/sources", bob.cookie)).json()).sources[0]
      ?.courseCode,
  ).toBe(course.code);
  const upperDeckId = deck.id.toUpperCase();
  const deletedDeck = await send("DELETE", "/slides/" + upperDeckId, alice.cookie);
  expect(await deletedDeck.json()).toEqual({ deleted: true, id: upperDeckId });
  expect((await send("GET", deckPath, alice.cookie)).status).toBe(404);
  expect(
    (await send("DELETE", assessmentPath, alice.cookie, undefined, assessmentIntent)).status,
  ).toBe(204);
});

it("rejects invalid metadata queries before saving or admitting an upload and bounds JSON bodies", async () => {
  const admit = vi.spyOn(jobs, "admit");
  for (const query of [
    "status=unknown",
    "status=",
    "status=draft&status=ready",
    "courseCode=++",
    "courseCode=CS&courseCode=CS",
  ]) {
    const params = "?" + query;
    expect(
      (await send("POST", "/sources/upload" + params, alice.cookie, undefined, ingestionIntent))
        .status,
    ).toBe(400);
    expect(admit).not.toHaveBeenCalled();
    expect(
      (await send("PUT", "/slides/" + deck.id + params, alice.cookie, deck, slideIntent)).status,
    ).toBe(400);
    expect(
      (
        await send(
          "PUT",
          "/assessments/" + assessment.id + params,
          alice.cookie,
          assessment,
          assessmentIntent,
        )
      ).status,
    ).toBe(400);
  }
  expect(
    (
      await send("POST", "/courses", alice.cookie, {
        ...newCourse,
        description: "a".repeat(17_000),
      })
    ).status,
  ).toBe(413);
  expect((await send("POST", "/courses", alice.cookie, { ...newCourse, extra: true })).status).toBe(
    400,
  );
  expect(
    (await send("PATCH", "/sources/" + source.id, alice.cookie, {}, ingestionIntent)).status,
  ).toBe(400);
  for (const route of ["/courses/not-a-uuid", "/slides/not-a-uuid", "/admin/users/not-a-uuid"]) {
    expect((await send("DELETE", route, admin.cookie)).status).toBe(400);
  }
});

it("persists upload metadata on native and hybrid PDF, DOCX and PPTX jobs for the uploader", async () => {
  const pdfExtraction = vi
    .spyOn(SupervisedNativePdfExtractor.prototype, "extractWithVisualAssets")
    .mockImplementation(async ({ fileName }, { stagingRootDir }) => ({
      document: {
        id: randomUUID(),
        fileName,
        format: "pdf",
        status: "ready",
        segments: [{ id: randomUUID(), text: "Library lesson" }],
        warnings: [],
      },
      visualAssets: [],
      rejectedAssets: [],
      stagingJobDir: stagingRootDir,
      cleanupStaging: () => {},
    }));
  const officeExtraction = vi
    .spyOn(SupervisedNativeOfficeExtractor.prototype, "extract")
    .mockImplementation(async (input, options) =>
      input.format === "docx"
        ? extractNativeDocxDocument(input, options)
        : extractNativePptxDocument(input, options),
    );
  const prepareOffice = SupervisedNativeOfficeExtractor.prototype.prepareWithVisualAssets;
  const officeStaging = vi
    .spyOn(SupervisedNativeOfficeExtractor.prototype, "prepareWithVisualAssets")
    .mockImplementation(async function (this: SupervisedNativeOfficeExtractor, input, options) {
      if (input.format === "docx") return prepareOffice.call(this, input, options);
      return {
        document: extractNativePptxDocument(input, options),
        visualAssets: [],
        targets: [],
      };
    });
  onTestFinished(() => {
    pdfExtraction.mockRestore();
    officeExtraction.mockRestore();
    officeStaging.mockRestore();
  });
  await createCourse();
  const pdf = buildSyntheticPdf([
    { operations: ["BT /F1 12 Tf 72 720 Td (Library lesson) Tj ET"] },
  ]);
  const formats = [
    ["pdf", "application/pdf", pdf],
    [
      "docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buildSimpleDocx(["Library lesson"]),
    ],
    [
      "pptx",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      buildSimplePptx(),
    ],
  ] as const;
  for (const mode of ["native-only", "hybrid"]) {
    for (const [format, type, content] of formats) {
      const form = new FormData();
      form.append("file", new Blob([Uint8Array.from(content)], { type }), "lesson." + format);
      const upload = await send(
        "POST",
        "/sources/upload?courseCode=CS101&status=ready",
        alice.cookie,
        form,
        {
          ...ingestionIntent,
          "X-PaperForge-Upload-Owner": alice.user.id,
          "X-PaperForge-Extraction-Mode": mode,
          "X-PaperForge-External-Visual-Consent": "authorized",
        },
      );
      expect(upload.status, mode + " " + format).toBe(202);
      const { jobId } = IngestionJobSchema.parse(await upload.json());
      const jobPath = "/ingestion-jobs/" + jobId;
      const readJob = async () =>
        IngestionJobSchema.parse(await (await send("GET", jobPath, alice.cookie)).json());
      await expect
        .poll(async () => (await readJob()).status, { timeout: 8_000 })
        .toMatch(/^(completed|failed|cancelled)$/);
      const outcome = await readJob();
      expect(outcome, mode + " " + format).toMatchObject({ status: "completed" });
      expect((await send("GET", jobPath, bob.cookie)).status).toBe(404);
    }
  }
  const results = SourceListSchema.parse(
    await (await send("GET", "/sources", alice.cookie)).json(),
  );
  expect(results.sources).toHaveLength(6);
  for (const entry of results.sources) {
    expect(entry).toMatchObject({ courseCode: "CS101", draftStatus: "ready", ...versions });
  }
  expect(await (await send("GET", "/sources", bob.cookie)).json()).toEqual({ sources: [] });
}, 30_000);

it("handles administration, account guards, session revocation, and sanitized diagnostics", async () => {
  await createCourse(bob.cookie);
  const users = await send("GET", "/admin/users", admin.cookie);
  expect(users.headers.get("cache-control")).toBe("no-store");
  expect(AdminUserListResponseSchema.parse(await users.json()).users).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: admin.user.id, role: "admin" }),
      expect.objectContaining({ id: alice.user.id, role: "educator" }),
      expect.objectContaining({
        id: bob.user.id,
        counts: { courses: 1, sources: 0, assessments: 0, slideDecks: 0 },
      }),
    ]),
  );
  const diagnostics = await send("GET", "/admin/diagnostics", admin.cookie);
  const diagnosticsText = await diagnostics.text();
  expect(AdminDiagnosticsSchema.parse(JSON.parse(diagnosticsText))).toEqual({
    status: "ok",
    nodeEnv: "test",
    aiProvider: "openai-compatible",
    aiModel: "library-model",
    aiBaseUrl: "http://127.0.0.1:1234/v1",
    visionMode: "openai-compatible",
    databaseSchemaVersion: CURRENT_DATABASE_SCHEMA_VERSION,
    counts: {
      users: 3,
      admins: 1,
      educators: 2,
      courses: 1,
      sources: 0,
      assessments: 0,
      slideDecks: 0,
    },
  });
  for (const secret of [
    adminPassword,
    educatorPassword,
    env.AI_API_KEY,
    env.GEMINI_API_KEY,
    admin.cookie,
    "private-user",
    "private-pass",
    "private-query",
    "private-fragment",
  ]) {
    expect(diagnosticsText).not.toContain(secret);
  }
  const selfPath = "/admin/users/" + admin.user.id;
  for (const [method, body] of [
    ["PATCH", { disabled: true }],
    ["PATCH", { role: "educator" }],
    ["DELETE", undefined],
  ] as const) {
    const response = await send(method, selfPath, admin.cookie, body);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { message: expect.stringContaining("your own account") },
    });
  }
  expect(
    (await send("PATCH", "/admin/users/" + placeholder, admin.cookie, { disabled: true })).status,
  ).toBe(404);
  const bobPath = "/admin/users/" + bob.user.id.toUpperCase();
  const disabled = await send("PATCH", bobPath, admin.cookie, {
    disabled: true,
    displayName: "Former educator",
  });
  expect(AdminUserResponseSchema.parse(await disabled.json()).user).toMatchObject({
    disabled: true,
    displayName: "Former educator",
  });
  expect((await send("GET", "/courses", bob.cookie)).status).toBe(401);
  const removed = await send("DELETE", bobPath, admin.cookie);
  expect(await removed.json()).toEqual({ deleted: true, id: bob.user.id.toUpperCase() });
  expect((await send("DELETE", bobPath, admin.cookie)).status).toBe(404);
});

it("blocks account deletion during ingestion and source-consuming writes", async () => {
  const userPath = "/admin/users/" + alice.user.id;
  const admission = jobs.admit();
  if (admission.kind !== "admitted") throw new Error("Expected a reserved ingestion job.");
  try {
    expect((await send("DELETE", userPath, admin.cookie)).status).toBe(409);
  } finally {
    admission.abandon();
  }
  runAsOwner(alice.user.id, () => local.repositories.sources.save(source));
  const entered = deferred();
  const finish = deferred();
  const generate = generation.generateSlideOutline;
  vi.spyOn(generation, "generateSlideOutline").mockImplementation(async (...args) => {
    entered.resolve();
    await finish.promise;
    return generate(...args);
  });
  const pending = send(
    "POST",
    "/slides/generate-outline",
    alice.cookie,
    {
      title: "Lesson",
      targetSlideCount: 2,
      sourceReferences: [{ documentId: source.id }],
    },
    slideIntent,
  );
  try {
    await Promise.race([
      entered.promise,
      pending.then(() => {
        throw new Error("Source generation did not start.");
      }),
    ]);
    expect((await send("DELETE", userPath, admin.cookie)).status).toBe(409);
  } finally {
    finish.resolve();
  }
  expect((await pending).status).toBe(200);
  expect((await send("DELETE", userPath, admin.cookie)).status).toBe(200);
});

it("returns success and a cleanup header for a committed account deletion with file errors", async () => {
  const users = local.repositories.users;
  const remove = users.delete;
  vi.spyOn(users, "delete").mockImplementationOnce((id) => {
    expect(remove(id)).toBe(true);
    throw new AggregateError([new Error("Private path and account personal data")]);
  });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const response = await send("DELETE", "/admin/users/" + alice.user.id, admin.cookie);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ deleted: true, id: alice.user.id });
  expect(response.headers.get("x-paperforge-cleanup")).toBe("incomplete");
  expect(log).toHaveBeenCalledExactlyOnceWith(
    "Account deleted but private file cleanup was incomplete.",
  );
  expect((await send("GET", "/courses", alice.cookie)).status).toBe(401);
});

it("rejects an upload for another account before admission or body consumption", async () => {
  const admit = vi.spyOn(jobs, "admit");
  const request = new Request(origin + "/api/v1/sources/upload", {
    method: "POST",
    headers: {
      host,
      origin,
      cookie: bob.cookie,
      ...ingestionIntent,
      "X-PaperForge-Upload-Owner": alice.user.id,
    },
    body: "unread",
  });
  const response = await app.request(request);
  expect(response.status).toBe(412);
  expect(request.bodyUsed).toBe(false);
  expect(admit).not.toHaveBeenCalled();
});

it("clears a deleted course at import even if another account has that code", async () => {
  const course = await createCourse();
  await createCourse(bob.cookie);
  runAsOwner(alice.user.id, () => {
    local.repositories.courses.delete(course.id);
    local.persistSourceImport(source, new Uint8Array([1]), () => {}, { courseCode: course.code });
    expect(local.repositories.sources.list().sources[0]?.courseCode).toBeNull();
  });
});
