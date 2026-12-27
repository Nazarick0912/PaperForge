import {
  AuthUserResponseSchema,
  INGESTION_INTENT_HEADER,
  INGESTION_INTENT_VALUE,
} from "@paperforge/shared";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { DEV_ACCOUNT_DEFAULTS, parseEnv } from "../src/config/env.js";
import {
  AccountGuardError,
  DuplicateCourseCodeError,
  RecordOwnershipConflictError,
  runAsOwner,
  openLocalPersistence,
} from "../src/infrastructure/database/index.js";
import { openPrivateStorage } from "../src/infrastructure/storage/index.js";
import { createIngestionRuntime } from "../src/ingestion-runtime.js";
import {
  createAuthService,
  seedAccounts,
  hashPassword,
  verifyPassword,
} from "../src/services/auth.js";
import { createServiceFixtures } from "../src/services/fixtures/index.js";
import { IngestionJobs } from "../src/services/documents/ingestion-jobs.js";
import { testAuth } from "./helpers/auth.js";
import { buildSimpleDocx } from "./helpers/synthetic-docx.js";
import { addSyntheticOfficeImages } from "./helpers/synthetic-office-images.js";

let root: string;
let local: ReturnType<typeof openLocalPersistence>;
let db: DatabaseSync;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "pf-account-"));
  local = openLocalPersistence(root);
  db = new DatabaseSync(openPrivateStorage(root).databasePath);
});
afterEach(() => {
  db.close();
  local.close();
  rmSync(root, { recursive: true, force: true });
});
const host = "127.0.0.1:3000";
const env = parseEnv({ NODE_ENV: "test" });
const credentials = { email: "user@example.test", password: "12345678" };
const registration = { ...credentials, displayName: "Test", role: "admin" };
function request(
  app: ReturnType<typeof createApp>,
  endpoint: string,
  body?: unknown,
  cookie = "",
  headers: Record<string, string> = {},
) {
  return app.request("https://" + host + "/api/v1/auth/" + endpoint, {
    headers: { host, "content-type": "application/json", cookie, ...headers },
    method: body ? "POST" : "GET",
    body: JSON.stringify(body),
  });
}

it("salts password hashes, rejects mismatches and never echoes invalid secrets", async () => {
  const hash = await hashPassword("12345678");
  expect(hash).not.toEqual(await hashPassword("12345678"));
  expect(await verifyPassword("12345678", hash)).toBe(true);
  expect(await verifyPassword("12345678 ", hash)).toBe(false);
  expect(await verifyPassword("12345678")).toBe(false);
  for (const secret of ["short", "z".repeat(129)]) {
    expect(() => parseEnv({ PAPERFORGE_ADMIN_PASSWORD: secret })).toThrow(
      /PAPERFORGE_ADMIN_PASSWORD/,
    );
    expect(() => parseEnv({ PAPERFORGE_ADMIN_PASSWORD: secret })).not.toThrow(secret);
  }
});

it("registers educators only, keeps tokens private, reloads roles and enforces expiry, logout and disable", async () => {
  const { users } = local.repositories;
  const app = createApp(env, {
    auth: createAuthService(local.repositories),
    accounts: local.repositories,
  });
  const registered = await request(app, "register", registration);
  expect(registered.status).toBe(201);
  expect(registered.headers.get("cache-control")).toBe("no-store");
  const { user } = AuthUserResponseSchema.parse(await registered.json());
  expect(user.role).toBe("educator");
  expect(user).not.toHaveProperty("passwordHash");
  const header = registered.headers.get("set-cookie")!;
  for (const attr of ["HttpOnly", "Secure", "Path=/", "Max-Age=604800", "SameSite=Lax"])
    expect(header).toContain(attr);
  const cookie = header.split(";")[0]!;
  expect(cookie).toMatch(/^pf_session=[0-9a-f]{64}$/);
  expect(db.prepare("SELECT token_hash FROM sessions").get()).toEqual({
    token_hash: createHash("sha256").update(cookie.split("=")[1]!).digest("hex"),
  });
  expect(
    (await request(app, "register", { ...registration, email: credentials.email.toUpperCase() }))
      .status,
  ).toBe(409);
  const forbidden = await app.request("/api/v1/admin/users", { headers: { cookie, host } });
  expect(forbidden.status).toBe(403);
  expect(await forbidden.json()).toMatchObject({
    error: { message: "Administrator access required." },
  });
  users.update(user.id, { role: "admin" });
  expect(await (await request(app, "me", undefined, cookie)).json()).toMatchObject({
    user: { role: "admin" },
  });
  db.exec("UPDATE sessions SET expires_at='2001-01-01T00:00:00.000Z'");
  expect((await request(app, "me", undefined, cookie)).status).toBe(401);
  expect(db.prepare("SELECT 1 FROM sessions").get()).toBeUndefined();
  const login = await request(app, "login", credentials);
  expect(login.status).toBe(200);
  const second = login.headers.get("set-cookie")!.split(";")[0]!;
  const logout = await request(app, "logout", {}, second);
  expect(await logout.json()).toEqual({ ok: true });
  expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
  expect((await request(app, "me", undefined, second)).status).toBe(401);
  await request(app, "login", credentials);
  users.create({
    role: "admin",
    email: "second@example.test",
    displayName: "Second",
    passwordHash: "unused",
  });
  users.update(user.id, { disabled: true });
  expect(db.prepare("SELECT 1 FROM sessions").get()).toBeUndefined();
  expect((await request(app, "login", credentials)).status).toBe(403);
  const wrong = await request(app, "login", { ...credentials, password: "wrong" });
  expect(wrong.status).toBe(401);
  expect(await wrong.json()).toEqual(
    await (await request(app, "login", { ...credentials, email: "unknown@example.test" })).json(),
  );
});

it("fails closed before protected handlers and enforces host, origin and bounded JSON", async () => {
  const r = local.repositories;
  const app = createApp(env, {
    slideDecks: r.slideDecks,
    exam: { sources: r.sources, blueprintLifecycle: r.examBlueprintLifecycle },
    assessments: { repository: r.assessments, privateDir: root },
    quiz: { sources: r.sources, assessments: r.assessments },
    ingestion: {
      readSource: () => undefined,
      jobs: { admit: () => ({ kind: "busy" }), get: () => undefined, cancel: () => undefined },
    },
  });
  const routes = app.routes.filter(
    (route) =>
      route.method !== "ALL" && !/^\/api\/v1\/(dev\/|health|auth\/(?!me))/.test(route.path),
  );
  expect(routes.length).toBeGreaterThan(12);
  for (const route of routes) {
    const res = await app.request(route.path.replace(/:\w+/g, randomUUID()), {
      method: route.method,
      headers: { host },
    });
    expect(res.status, route.path).toBe(401);
    expect(await res.json()).toEqual({
      error: { code: "HTTP_ERROR", message: "Sign in to continue." },
    });
  }
  for (const headers of [
    { host: "external.example" },
    { origin: "http://external.example" },
    { "sec-fetch-site": "same-site" },
  ] as Record<string, string>[]) {
    expect((await request(app, "register", registration, "", headers)).status).toBe(403);
  }
  // The web app reads this text to tell a wrong address from a disabled account.
  const wrongHost = await request(app, "register", registration, "", { host: "localhost:3000" });
  expect(wrongHost.status).toBe(403);
  expect(await wrongHost.json()).toMatchObject({
    error: { message: expect.stringContaining("PaperForge loopback address") },
  });
  const signed = createApp(env, { auth: createAuthService(r) });
  expect((await request(signed, "login", { password: "x".repeat(9000) })).status).toBe(413);
  expect(await (await request(app, "config")).json()).toEqual({
    devQuickFillEnabled: false,
    devAccounts: [],
  });
  expect(
    await (await request(createApp(parseEnv({ NODE_ENV: "production" })), "config")).json(),
  ).toEqual({ devQuickFillEnabled: false, devAccounts: [] });
  expect(await (await request(createApp(parseEnv({})), "config")).json()).toMatchObject({
    devQuickFillEnabled: true,
    devAccounts: [{ label: "Educator" }, { label: "Admin" }],
  });
});

it("refuses unconfigured production bootstrap and revokes a squatter before promotion", async () => {
  const r = local.repositories;
  const prod = parseEnv({ NODE_ENV: "production" });
  await expect(seedAccounts(prod, r)).rejects.toThrow(/PAPERFORGE_ADMIN_EMAIL/);
  const service = createAuthService(r);
  const previous = (await service.register(registration))!;
  const hash = r.users.byEmail(credentials.email)!.passwordHash;
  const config = { ...prod, PAPERFORGE_ADMIN_EMAIL: credentials.email };
  await expect(seedAccounts(config, r)).rejects.toThrow(/PAPERFORGE_ADMIN_PASSWORD/);
  expect(service.authenticate(previous.token)?.role).toBe("educator");
  const password = "new pass";
  expect(await seedAccounts({ ...config, PAPERFORGE_ADMIN_PASSWORD: password }, r)).toBe(
    previous.user.id,
  );
  expect(service.authenticate(previous.token)).toBeUndefined();
  expect(r.sessions.create(previous.user.id, hash, "stale", "2099-01-01T00:00:00.000Z")).toBe(
    false,
  );
  await seedAccounts({ ...config, PAPERFORGE_ADMIN_PASSWORD: "different" }, r);
  await seedAccounts(prod, r);
  expect(await service.login(credentials)).toBeUndefined();
  expect(await service.login({ ...credentials, password })).toMatchObject({
    user: { role: "admin" },
  });
  expect(r.users.list()).toHaveLength(1);
  db.exec("UPDATE users SET disabled=1");
  await expect(seedAccounts(config, r)).rejects.toThrow(/PAPERFORGE_ADMIN_PASSWORD/);
});
it("seeds development accounts idempotently and updates configured credentials", async () => {
  const r = local.repositories;
  const id = await seedAccounts(env, r);
  const auth = createAuthService(r);
  const result = await auth.login({ email: "admin@paperforge.local", password: "AdminPass123!" });
  if (!result || result === "disabled") throw new Error("Expected admin sign-in");
  expect(await seedAccounts(env, r)).toBe(id);
  expect(auth.authenticate(result.token)?.id).toBe(id);
  await seedAccounts({ ...env, PAPERFORGE_ADMIN_PASSWORD: "changed!" }, r);
  expect(auth.authenticate(result.token)).toBeUndefined();
  expect(await auth.login({ email: "admin@paperforge.local", password: "changed!" })).toMatchObject(
    { user: { id } },
  );
  expect(r.users.list()).toHaveLength(2);
});

const publishedAdmin = {
  email: DEV_ACCOUNT_DEFAULTS.PAPERFORGE_ADMIN_EMAIL,
  password: DEV_ACCOUNT_DEFAULTS.PAPERFORGE_ADMIN_PASSWORD,
};
const publishedEducator = {
  email: DEV_ACCOUNT_DEFAULTS.PAPERFORGE_DEV_EDUCATOR_EMAIL,
  password: DEV_ACCOUNT_DEFAULTS.PAPERFORGE_DEV_EDUCATOR_PASSWORD,
};

it("locks published development credentials in production and restores their owners and work in development", async () => {
  const r = local.repositories;
  const auth = createAuthService(r);
  await seedAccounts(env, r);
  const accounts = [publishedAdmin, publishedEducator].map((credentials, index) => {
    const session = seedSession(r, credentials.email);
    expect(auth.authenticate(session.token)).toEqual(session.user);
    const course = runAsOwner(session.user.id, () =>
      r.courses.create({ code: "CS", title: `Course ${index}` }),
    );
    return { ...session, credentials, course };
  });
  const prod = parseEnv({ NODE_ENV: "production" });
  await expect(seedAccounts(prod, r)).rejects.toThrow(/PAPERFORGE_ADMIN_EMAIL/);
  const { sources } = createServiceFixtures();
  r.sources.save(sources.instructional);
  const adminId = await seedAccounts(
    {
      ...prod,
      PAPERFORGE_ADMIN_EMAIL: "production@example.test",
      PAPERFORGE_ADMIN_PASSWORD: "synthetic-production-password",
    },
    r,
  );
  expect(await seedAccounts(prod, r)).toBe(adminId);
  expect(runAsOwner(adminId, () => r.sources.get(sources.instructional.id))).toBeDefined();
  expect(() => r.users.update(adminId, { role: "educator" })).toThrow(/active administrator/);
  for (const { credentials, token, user, course } of accounts) {
    expect(await auth.login(credentials)).toBeUndefined();
    expect(auth.authenticate(token)).toBeUndefined();
    expect(r.users.byEmail(user.email)?.user).toMatchObject({
      id: user.id,
      role: user.role,
      disabled: user.disabled,
    });
    expect(runAsOwner(user.id, () => r.courses.list())).toEqual([course]);
  }
  await seedAccounts(env, r);
  for (const { credentials, user, course } of accounts) {
    expect(await auth.login(credentials)).toMatchObject({ user: { id: user.id } });
    expect(runAsOwner(user.id, () => r.courses.list())).toEqual([course]);
  }
});

it("locks a disabled admin with a published password and keeps the account disabled", async () => {
  const r = local.repositories;
  await seedAccounts(env, r);
  const credentials = { ...publishedAdmin, email: "former-admin@example.test" };
  const admin = r.users.create({
    email: credentials.email,
    displayName: "Former admin",
    passwordHash: await hashPassword(credentials.password),
    role: "admin",
  });
  r.users.update(admin.id, { disabled: true });
  await seedAccounts(
    parseEnv({
      NODE_ENV: "production",
      PAPERFORGE_ADMIN_EMAIL: "production@example.test",
      PAPERFORGE_ADMIN_PASSWORD: "synthetic-production-password",
    }),
    r,
  );
  expect(r.users.byEmail(admin.email)?.user.disabled).toBe(true);
  r.users.update(admin.id, { disabled: false });
  expect(await createAuthService(r).login(credentials)).toBeUndefined();
});

it("rotates a configured admin's published password and preserves a different educator password", async () => {
  const r = local.repositories;
  const auth = createAuthService(r);
  const educatorPassword = "custom-educator-password";
  await seedAccounts({ ...env, PAPERFORGE_DEV_EDUCATOR_PASSWORD: educatorPassword }, r);
  const previous = seedSession(r, publishedAdmin.email);
  expect(auth.authenticate(previous.token)).toEqual(previous.user);
  const educator = r.users.byEmail(publishedEducator.email);
  const password = "custom-admin-password";
  await seedAccounts(
    parseEnv({
      NODE_ENV: "production",
      PAPERFORGE_ADMIN_EMAIL: publishedAdmin.email,
      PAPERFORGE_ADMIN_PASSWORD: password,
    }),
    r,
  );
  expect(auth.authenticate(previous.token)).toBeUndefined();
  expect(await auth.login(publishedAdmin)).toBeUndefined();
  expect(await auth.login({ ...publishedAdmin, password })).toMatchObject({
    user: { id: previous.user.id },
  });
  expect(r.users.byEmail(publishedEducator.email)).toEqual(educator);
});

it("keeps an explicitly configured published admin password and its session", async () => {
  const r = local.repositories;
  const auth = createAuthService(r);
  await seedAccounts(env, r);
  const previous = await auth.login(publishedAdmin);
  if (!previous || previous === "disabled") throw new Error("Expected development sign-in");
  await seedAccounts(
    parseEnv({
      NODE_ENV: "production",
      PAPERFORGE_ADMIN_EMAIL: publishedAdmin.email,
      PAPERFORGE_ADMIN_PASSWORD: publishedAdmin.password,
    }),
    r,
  );
  expect(auth.authenticate(previous.token)).toEqual(previous.user);
  expect(await auth.login(publishedAdmin)).toMatchObject({ user: previous.user });
  expect(await auth.login(publishedEducator)).toBeUndefined();
});

it("preserves a promoted development educator and still rejects identical seed emails", async () => {
  const r = local.repositories;
  await seedAccounts(env, r);
  const educator = r.users.byEmail(publishedEducator.email)!.user;
  r.users.update(educator.id, { role: "admin" });
  const password = "changed-educator-password";
  await seedAccounts({ ...env, PAPERFORGE_DEV_EDUCATOR_PASSWORD: password }, r);
  expect(await createAuthService(r).login({ ...publishedEducator, password })).toMatchObject({
    user: { id: educator.id, role: "admin" },
  });
  await expect(
    seedAccounts({ ...env, PAPERFORGE_DEV_EDUCATOR_EMAIL: publishedAdmin.email }, r),
  ).rejects.toThrow("The development educator must have a separate educator account.");
});

it("returns the current role when the account changes during password verification", async () => {
  const r = local.repositories;
  const auth = createAuthService(r);
  const registered = await auth.register(registration);
  if (!registered) throw new Error("Expected registration");
  const pending = auth.login(credentials);
  r.users.update(registered.user.id, { role: "admin" });
  const result = await pending;
  if (!result || result === "disabled") throw new Error("Expected sign-in");
  expect(result.user).toEqual(auth.authenticate(result.token));
  expect(result.user.role).toBe("admin");
});

function setup() {
  const r = local.repositories;
  const a = testAuth(r);
  const admin = r.users.create({
    email: "admin@example.test",
    role: "admin",
    displayName: "Admin",
    passwordHash: "unused",
  });
  const b = <T>(fn: () => T) => runAsOwner(admin.id, fn);
  return { r, a, b, admin };
}

function sessionHeaders(r: typeof local.repositories, id: string, hash: string) {
  const token = randomUUID().replaceAll("-", "").repeat(2);
  expect(
    r.sessions.create(
      id,
      hash,
      createHash("sha256").update(token).digest("hex"),
      "2099-01-01T00:00:00.000Z",
    ),
  ).toBe(true);
  return { host, cookie: "pf_session=" + token, "content-type": "application/json" };
}

function seedSession(r: typeof local.repositories, email: string) {
  const account = r.users.byEmail(email);
  if (!account) throw new Error("Expected a seeded account");
  const { user, passwordHash } = account;
  const { cookie } = sessionHeaders(r, user.id, passwordHash);
  return { user, token: cookie.slice("pf_session=".length) };
}

it("refuses a pending HTTP admin update after the sender is demoted", async () => {
  const { r, a, admin } = setup();
  const otherAdmin = r.users.create({
    email: "other-admin@example.test",
    role: "admin",
    displayName: "Other admin",
    passwordHash: "unused",
  });
  const app = createApp(env, { auth: createAuthService(r), accounts: r });
  let startReading!: () => void;
  const started = new Promise<void>((resolve) => {
    startReading = resolve;
  });
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const readable = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        stream = controller;
      },
      pull() {
        startReading();
      },
    },
    { highWaterMark: 0 },
  );
  const init: RequestInit = {
    method: "PATCH",
    headers: sessionHeaders(r, admin.id, "unused"),
    body: readable,
    duplex: "half",
  };
  const pending = Promise.resolve(
    app.request(new Request(`http://${host}/api/v1/admin/users/${a.user.id}`, init)),
  );
  await Promise.race([
    started,
    pending.then((response) => {
      throw new Error(`PATCH returned ${response.status} before reading the body`);
    }),
  ]);
  let demotion: Response;
  try {
    demotion = await app.request(`/api/v1/admin/users/${admin.id}`, {
      method: "PATCH",
      headers: sessionHeaders(r, otherAdmin.id, "unused"),
      body: JSON.stringify({ role: "educator" }),
    });
  } finally {
    stream.enqueue(new TextEncoder().encode(JSON.stringify({ displayName: "Changed" })));
    stream.close();
  }
  expect(demotion.status).toBe(200);
  const response = await pending;
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({
    error: { message: "Administrator access required." },
  });
  expect(r.users.byEmail(a.user.email)?.user.displayName).toBe(a.user.displayName);
  expect(() => runAsOwner(admin.id, () => r.users.delete(a.user.id))).toThrow(
    "Administrator access required.",
  );
});

it("allows HTTP PDF deletion with another educator's quiz and deck references but blocks its own quiz reference", async () => {
  const { r, a } = setup();
  const other = r.users.create({
    email: "other-educator@example.test",
    role: "educator",
    displayName: "Other educator",
    passwordHash: "unused",
  });
  const { sources, quiz, slides } = createServiceFixtures();
  const pdf = sources.instructional;
  const original = local.sourceFiles.write(Buffer.from("original"));
  a.asOwner(() => r.sources.save(pdf, original));
  runAsOwner(other.id, () => r.assessments.create(quiz.assessment));
  // Represent a stored cross-owner deck without going through source resolution as its owner.
  r.slideDecks.save(slides.deck);
  db.prepare("UPDATE slide_decks SET owner_user_id=? WHERE id=?").run(other.id, slides.deck.id);
  const app = createApp(env, {
    auth: createAuthService(r),
    ingestion: {
      readSource: (id) => r.sources.get(id)?.document,
      deleteUploadedSource: local.deleteUploadedSource,
      jobs: {
        processing: false,
        admit: () => ({ kind: "busy" }),
        get: () => undefined,
        cancel: () => undefined,
      },
    },
  });
  const headers = {
    ...sessionHeaders(r, a.user.id, "unusable"),
    origin: `http://${host}`,
    [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
  };
  const deletePdf = () => app.request(`/api/v1/sources/${pdf.id}`, { method: "DELETE", headers });
  const ownQuiz = { ...quiz.assessment, id: randomUUID() };
  a.asOwner(() => r.assessments.create(ownQuiz));
  expect((await deletePdf()).status).toBe(409);
  a.asOwner(() => r.assessments.delete(ownQuiz.id));
  const deleted = await deletePdf();
  expect(deleted.status).toBe(204);
  expect(local.sourceFiles.exists(original)).toBe(false);
  runAsOwner(other.id, () => {
    expect(r.assessments.get(quiz.assessment.id)).toEqual(quiz.assessment);
    expect(r.slideDecks.get(slides.deck.id)).toEqual(slides.deck);
  });
});

it.each(["docx"] as const)(
  "deletes a %s upload and its visuals only for its owner after saved references are removed",
  async (format) => {
    const { r, a, admin } = setup();
    const runtime = createIngestionRuntime({ env, local });
    try {
      const app = createApp(env, {
        auth: createAuthService(r),
        ingestion: runtime.routeDependencies,
      });
      const { content } = addSyntheticOfficeImages(buildSimpleDocx(["Lesson"]), format, 1);
      const prepared = await runtime.prepareOfficeVisuals({
        format,
        content,
        fileName: `lesson.${format}`,
      });
      const id = prepared.document.id;
      const visuals = a.asOwner(() =>
        local.persistPdfImportWithVisualAssets(prepared, content, () => {}),
      );
      expect(visuals.length).toBeGreaterThan(0);
      const original = a.asOwner(() => r.sources.get(id))!.originalFileKey!;
      const remove = (session: ReturnType<typeof sessionHeaders>) =>
        app.request(`/api/v1/sources/${id}`, {
          method: "DELETE",
          headers: {
            ...session,
            origin: `http://${host}`,
            [INGESTION_INTENT_HEADER]: INGESTION_INTENT_VALUE,
          },
        });
      expect((await remove(sessionHeaders(r, admin.id, "unused"))).status).toBe(404);

      const owner = sessionHeaders(r, a.user.id, "unusable");
      const quiz = createServiceFixtures().quiz.assessment;
      quiz.sourceReferences = [{ documentId: id }];
      a.asOwner(() => r.assessments.create(quiz));
      const blocked = await remove(owner);
      expect(blocked.status).toBe(409);
      expect(await blocked.text()).toContain("This document is used");
      expect(a.asOwner(() => r.sources.get(id))?.document).toEqual(prepared.document);
      expect(local.sourceFiles.read(original)).toEqual(Buffer.from(content));
      expect(a.asOwner(() => r.sources.getVisualAssets(id))).toEqual(
        expect.arrayContaining([...visuals]),
      );
      for (const asset of visuals)
        expect(local.sourceVisualFiles.exists(asset.storageKey)).toBe(true);

      a.asOwner(() => r.assessments.delete(quiz.id));
      const deleted = await remove(owner);
      expect(deleted.status).toBe(204);
      expect(deleted.headers.get("X-PaperForge-Cleanup")).toBeNull();
      expect(a.asOwner(() => r.sources.get(id))).toBeUndefined();
      expect(a.asOwner(() => r.sources.getVisualAssets(id))).toEqual([]);
      expect(local.sourceFiles.exists(original)).toBe(false);
      for (const asset of visuals)
        expect(local.sourceVisualFiles.exists(asset.storageKey)).toBe(false);
    } finally {
      await runtime.jobs.shutdown();
    }
  },
  20_000,
);

it("blocks self restriction and loss of the last active administrator inside transactions", () => {
  const { r, b, admin } = setup();
  for (const op of [
    () => r.users.update(admin.id, { disabled: true }),
    () => r.users.update(admin.id, { role: "educator" }),
    () => r.users.delete(admin.id),
  ]) {
    expect(() => b(() => op())).toThrow(AccountGuardError);
    expect(op).toThrow(/active administrator/);
  }
  expect(r.users.diagnosticsCounts()).toMatchObject({ users: 2, admins: 1, educators: 1 });
});

it("rolls back every source when a course assignment fails after a write", () => {
  const { r, a } = setup();
  const source = createServiceFixtures().sources.instructional;
  const ids = [source.id, randomUUID()];
  a.asOwner(() => {
    for (const id of ids) r.sources.save({ ...source, id });
    db.exec(`CREATE TRIGGER fail_assignment AFTER UPDATE OF course_code ON source_documents
      WHEN (SELECT count(*) FROM source_documents WHERE course_code='CS') = 2
      BEGIN SELECT RAISE(FAIL,'stop assignment'); END`);
    expect(() => r.sources.assignCourse({ ids, courseCode: "CS" })).toThrow("stop assignment");
    expect(r.sources.list().sources.map((row) => row.courseCode)).toEqual([null, null]);
  });
});

it("keeps metadata through saves and cascades case-insensitive course edits only within one account", () => {
  const { r, a, b } = setup();
  const { exam, slides, sources } = createServiceFixtures();
  const other = b(() => r.courses.create({ code: "CS", title: "Other" }));
  const otherSource = { ...sources.instructional, id: randomUUID() };
  b(() => r.sources.save(otherSource, undefined, { courseCode: "cs" }));
  a.asOwner(() => {
    const course = r.courses.create({ code: "Cs", title: "Course" });
    expect(() => r.courses.create({ code: "CS", title: "Duplicate" })).toThrow(
      DuplicateCourseCodeError,
    );
    const metadata = { courseCode: "cs", status: "ready" as const };
    r.sources.save(sources.instructional, undefined, metadata);
    r.sources.updateMetadata(sources.instructional.id, { title: "Lecture", category: "Notes" });
    r.slideDecks.save(slides.deck, metadata);
    r.slideDecks.save(slides.deck);
    r.assessments.create(exam.assessment, metadata);
    r.assessments.save(exam.assessment);
    r.courses.update(course.id, { code: "CS101" });
    expect(r.slideDecks.listSummaries()[0]).toMatchObject({
      courseCode: "CS101",
      status: "ready",
      themeId: slides.deck.theme,
    });
    expect(r.assessments.listWithMetadata()[0]).toMatchObject({
      courseCode: "CS101",
      status: "ready",
      updatedAt: expect.any(String),
    });
    expect(r.sources.list().sources[0]).toMatchObject({
      courseCode: "CS101",
      title: "Lecture",
      category: "Notes",
      draftStatus: "ready",
    });
    expect(r.courses.delete(course.id)).toBe(true);
    expect(r.assessments.listWithMetadata()[0]?.courseCode).toBeNull();
    expect(r.slideDecks.listSummaries()[0]?.courseCode).toBeNull();
    expect(r.sources.list().sources[0]?.courseCode).toBeNull();
    expect(r.courses.delete(other.id)).toBe(false);
  });
  expect(b(() => r.sources.list().sources[0]?.courseCode)).toBe("cs");
});

it("keeps admitted and terminal jobs private and executes deferred persistence as the admitting owner", async () => {
  const { r, a, b } = setup();
  const source = createServiceFixtures().sources.instructional;
  let committed!: () => void;
  const persisted = new Promise<void>((resolve) => {
    committed = resolve;
  });
  const jobs = new IngestionJobs({
    extractor: { active: false, extract: async () => source },
    persist(...args) {
      local.persistSourceImport(...args);
      committed();
    },
  });
  const admission = a.asOwner(() => jobs.admit());
  if (admission.kind !== "admitted") throw new Error("Expected admission");
  try {
    const { jobId } = b(() =>
      admission.accept({
        fileName: "notes.pdf",
        format: source.format,
        content: Buffer.from("sample"),
      }),
    );
    expect(a.asOwner(() => jobs.get(jobId)?.status)).toBe("queued");
    expect(b(() => jobs.get(jobId))).toBeUndefined();
    expect(b(() => jobs.cancel(jobId))).toBeUndefined();
    // Preserve the real AsyncLocalStorage boundary across the deferred start.
    await persisted;
    expect(a.asOwner(() => jobs.get(jobId)?.status)).toBe("completed");
    expect(b(() => jobs.get(jobId))).toBeUndefined();
    expect(a.asOwner(() => r.sources.get(source.id)?.document)).toEqual(source);
    expect(b(() => r.sources.get(source.id))).toBeUndefined();
  } finally {
    await jobs.shutdown();
  }
});

function populate() {
  const { r, a, b, admin } = setup();
  const {
    sources: { instructional: source },
    exam: { candidate, blueprint, assessment },
    slides: { deck },
  } = createServiceFixtures();
  const draftId = candidate.id;
  const nowIso = new Date().toISOString();
  const workingDraft = {
    id: draftId,
    title: "Course",
    structuralSourceReferences: [{ documentId: source.id }],
    sections: [],
  };
  const draft = {
    id: draftId,
    sourceDocumentId: source.id,
    extractionMode: "offline" as const,
    originalCandidate: candidate,
    workingDraft,
    reviewDecisions: [],
    nowIso,
  };
  const confirm = {
    draftId,
    expectedRevision: 1,
    buildConfirmation: () => ({ blueprint, reviewDecisionsSnapshot: [], confirmedAt: nowIso }),
  };
  const generated = {
    assessment: { ...assessment, blueprintId: blueprint.id },
    generationMode: "mock" as const,
    confirmedBlueprintId: blueprint.id,
  };
  const original = local.sourceFiles.write(Buffer.from("original"));
  const visual = local.sourceVisualFiles.write(Buffer.from("visual"));
  const assetId = randomUUID();
  const course = a.asOwner(() => {
    r.sources.save(source, original);
    r.slideDecks.save(deck);
    r.examBlueprintLifecycle.createDraft(draft);
    r.examBlueprintLifecycle.confirmDraftAtomically(confirm);
    r.assessments.createGeneratedExam(generated);
    return r.courses.create({ code: "CS", title: "Algorithms" });
  });
  db.prepare("INSERT INTO source_visual_assets VALUES(?,?,?)").run(assetId, source.id, visual);
  return {
    a,
    b,
    admin,
    r,
    source,
    deck,
    course,
    blueprint,
    assessment,
    draft,
    confirm,
    generated,
    assetId,
    original,
    visual,
  };
}

it("scopes every content family, including joins, cursors and upserts, even for admins", () => {
  const {
    r,
    a,
    b,
    admin,
    source,
    deck,
    course,
    blueprint,
    assessment,
    draft,
    confirm,
    generated,
    assetId,
    original,
  } = populate();
  const { sources, blueprints, examBlueprintLifecycle: life, assessments, slideDecks, courses } = r;
  const unowned = { ...assessment, id: randomUUID() };
  assessments.create(unowned);
  a.asOwner(() => assessments.updateMetadata(assessment.id, { courseCode: "WEB 101" }));
  expect(a.asOwner(() => assessments.courseCode(assessment.id))).toBe("WEB 101");
  const id = assessment.id.toUpperCase();
  const status = { status: "ready" as const };
  const probes: [string, () => unknown, unknown][] = [
    ["assessment", () => assessments.get(id), undefined],
    ["null owner", () => assessments.get(unowned.id), undefined],
    ["exam", () => assessments.getExam(id), undefined],
    ["provenance", () => assessments.getExamWithProvenance(id), undefined],
    ["assessment list", () => assessments.list(), []],
    ["metadata list", () => assessments.listWithMetadata(), []],
    ["assessment course", () => assessments.courseCode(assessment.id), null],
    ["exam list", () => assessments.listExams(), []],
    ["filtered exams", () => assessments.listExams(blueprint.id), []],
    ["filtered provenance", () => assessments.listExamsWithProvenance(blueprint.id), []],
    ["all provenance", () => assessments.listExamsWithProvenance(), []],
    ["assessment metadata", () => assessments.updateMetadata(id, status), undefined],
    ["protected delete", () => assessments.delete(id), false],
    ["blueprint", () => blueprints.get(blueprint.id), undefined],
    ["blueprint metadata", () => blueprints.updateMetadata(blueprint.id, status), undefined],
    ["draft", () => life.getDraft(draft.id), undefined],
    ["draft list", () => life.listDrafts(), []],
    ["confirmation", () => life.getConfirmation(blueprint.id), undefined],
    ["confirmation list", () => life.listConfirmations(), []],
    ["confirmations by draft", () => life.listConfirmationsForDraft(draft.id), []],
    ["deck", () => slideDecks.get(deck.id), undefined],
    ["deck list", () => slideDecks.listSummaries(), []],
    ["deck metadata", () => slideDecks.updateMetadata(deck.id, status), undefined],
    ["deck deletion", () => slideDecks.delete(deck.id), false],
    ["course list", () => courses.list(), []],
    ["course update", () => courses.update(course.id, { title: "Other" }), undefined],
    ["course delete", () => courses.delete(course.id), false],
    ["source", () => sources.get(source.id), undefined],
    ["source list", () => sources.list().sources, []],
    ["cursor", () => sources.list(source.id).sources, []],
    ["source metadata", () => sources.updateMetadata(source.id, status), undefined],
    ["asset", () => sources.getVisualAsset(source.id, assetId), undefined],
    ["assets", () => sources.getVisualAssets(source.id), []],
    ["source deletion", () => sources.delete(source.id), false],
    ["PDF deletion", () => local.deleteUploadedSource(source.id), "missing"],
    ["source counts", () => Object.values(sources.countReferences(source.id)).some(Boolean), false],
    [
      "reconcile",
      () =>
        sources.reconcileFailedImport(source, original, () => {
          throw new Error("unexpected removal");
        }),
      false,
    ],
    [
      "visual reconcile",
      () =>
        sources.reconcileFailedImportWithVisualAssets(
          source,
          {
            key: original,
            removeIfOwned: () => {
              throw new Error("unexpected removal");
            },
          },
          [],
        ),
      false,
    ],
  ];
  b(() => {
    for (const [label, probe, expected] of probes) expect(probe(), label).toEqual(expected);
    for (const write of [
      () => assessments.save(assessment),
      () => assessments.create(assessment),
      () => assessments.save(unowned),
      () =>
        assessments.createGeneratedExam({
          ...generated,
          assessment: { ...generated.assessment, id: randomUUID() },
        }),
      () =>
        assessments.recordExamProvenance({
          assessmentId: id,
          confirmedBlueprintId: blueprint.id,
          generationMode: "mock",
        }),
      () => blueprints.save(blueprint),
      () => slideDecks.save(deck),
      () => sources.save(source),
      () => sources.saveWithVisualAssets(source, original, []),
    ])
      expect(write).toThrow(RecordOwnershipConflictError);
    expect(() => life.createDraft(draft)).toThrow();
    expect(() => life.updateDraft({ ...draft, draftId: draft.id, expectedRevision: 1 })).toThrow();
    expect(() => life.confirmDraftAtomically(confirm)).toThrow();
    expect(assessments.list()).toEqual([]);
  });
  expect(() =>
    db.prepare("UPDATE assessments SET owner_user_id=? WHERE id=?").run(admin.id, id),
  ).toThrow(/owner/i);
  expect(() => db.prepare("UPDATE assessments SET owner_user_id=NULL WHERE id=?").run(id)).toThrow(
    /owner/i,
  );
  expect(
    a.asOwner(() => assessments.getExamWithProvenance(id)?.provenance?.confirmedBlueprintId),
  ).toBe(blueprint.id);
  expect(a.asOwner(() => sources.getVisualAssets(source.id))).toHaveLength(1);
});

it("erases only the selected account, commits before removing private files and preserves monthly spend", () => {
  const { a, b, admin, r, source, original, visual, assetId } = populate();
  const attempt = randomUUID();
  db.prepare(
    `INSERT INTO ai_usage_attempts (
 attempt_id, job_id, prospective_source_id, finalized_source_id, region_id, visual_asset_id,
 owner_process_id, requested_model, returned_model_version, prompt_version, response_schema_version,
 accounting_month, pricing_version, usd_to_myr_rate, reserved_micro_myr, accounting_state,
 effective_micro_myr, overage_micro_myr, outcome_category, created_at, dispatched_at, settled_at,
 authorized_monthly_cap_micro_myr, authorized_document_cap_micro_myr, authorized_max_attempts_per_document,
 operation_kind, transport_state, transport_completed_at
 ) VALUES (?, ?, ?, ?, 'p1-r1', ?, 'pid-m4', 'gemini-4-hydrogen', NULL, 'vision-v2', 'resp-v2',
 '2026-12', 'gemini-4-hydrogen-paid-standard-2026-12-06', 4.5, 80000, 'unknown-potentially-chargeable',
 80000, 0, 'unrepresentable-usage', '2026-12-20T01:00:00.000Z', '2026-12-20T01:00:01.000Z',
 '2026-12-20T01:00:02.000Z', 20000000, 2000000, 20, 'vision', 'completed', '2026-12-20T01:00:02.000Z')`,
  ).run(attempt, randomUUID(), source.id, source.id, assetId);
  const spend = local.usageLedger.getMonthlySummary("2026-12");
  expect(spend.committedMicroMyr).toBe(80000);
  const other = { ...source, id: randomUUID() };
  b(() => r.sources.save(other));
  db.prepare("INSERT INTO account_erasures VALUES(?)").run(admin.id);
  expect(() => db.exec("DELETE FROM exam_assessment_provenance")).toThrow(/cannot be deleted/);
  expect(() => db.exec("DELETE FROM exam_blueprint_confirmations")).toThrow(/cannot be deleted/);
  db.exec("DELETE FROM account_erasures");
  r.sessions.create(a.user.id, "unusable", "tokenhash", "2099-01-01T00:00:00.000Z");
  expect(r.users.list().find((u) => u.id === a.user.id)?.counts).toEqual({
    assessments: 1,
    slideDecks: 1,
    sources: 1,
    courses: 1,
  });
  db.exec("CREATE TRIGGER fail_erase BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT,'stop'); END");
  expect(() => b(() => r.users.delete(a.user.id))).toThrow(/stop/);
  expect(local.sourceFiles.exists(original)).toBe(true);
  expect(local.sourceVisualFiles.exists(visual)).toBe(true);
  expect(db.prepare("SELECT * FROM account_erasures").get()).toBeUndefined();
  db.exec("DROP TRIGGER fail_erase");
  expect(b(() => r.users.delete(a.user.id))).toBe(true);
  expect(local.sourceFiles.exists(original)).toBe(false);
  expect(local.sourceVisualFiles.exists(visual)).toBe(false);
  expect(b(() => r.sources.get(other.id)?.document)).toEqual(other);
  for (const table of [
    "account_erasures",
    "courses",
    "sessions",
    "assessments",
    "slide_decks",
    "exam_blueprints",
    "exam_blueprint_drafts",
    "exam_blueprint_confirmations",
    "source_visual_assets",
    "exam_assessment_provenance",
  ])
    expect(db.prepare(`SELECT 1 FROM ${table}`).get(), table).toBeUndefined();
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(local.usageLedger.get(attempt)?.finalizedSourceId).toBeNull();
  expect(local.usageLedger.getMonthlySummary("2026-12")).toEqual(spend);
});

it("rejects another user's HTTP saves and reads while interleaving authenticated requests", async () => {
  const { r, a, admin, assessment, deck } = populate();
  const auth = createAuthService(r);
  const app = createApp(env, {
    auth,
    slideDecks: r.slideDecks,
    assessments: { repository: r.assessments, privateDir: root },
  });
  const first = sessionHeaders(r, a.user.id, "unusable");
  const second = sessionHeaders(r, admin.id, "unused");
  for (const [route, doc, intent] of [
    ["slides", deck, "slide-authoring"],
    ["assessments", assessment, "assessment-editor"],
  ] as const) {
    const url = "/api/v1/" + route + "/" + doc.id;
    const [own, foreign, write] = await Promise.all([
      app.request(url, { headers: first }),
      app.request(url, { headers: second }),
      app.request(url, {
        headers: { ...second, "X-PaperForge-Intent": intent },
        method: "PUT",
        body: JSON.stringify(doc),
      }),
    ]);
    expect(own.status).toBe(200);
    expect(foreign.status).toBe(404);
    expect(write.status).toBe(404);
    expect(await write.json()).toMatchObject({ error: { code: "NOT_FOUND" } });
  }
});

it("rotates a custom development admin and locks other admins using either published password", async () => {
  const r = local.repositories;
  const auth = createAuthService(r);
  const email = "custom@example.test";
  await seedAccounts({ ...env, PAPERFORGE_ADMIN_EMAIL: email }, r);
  const old = { email, password: publishedAdmin.password };
  const previous = seedSession(r, old.email);
  expect(auth.authenticate(previous.token)).toEqual(previous.user);
  const other = { email: "other@example.test", password: publishedEducator.password };
  r.users.create({
    email: other.email,
    displayName: "Other",
    role: "admin",
    passwordHash: await hashPassword(other.password),
  });
  const second = seedSession(r, other.email);
  expect(auth.authenticate(second.token)).toEqual(second.user);
  const password = "custom-production-password";
  await seedAccounts(
    parseEnv({
      NODE_ENV: "production",
      PAPERFORGE_ADMIN_EMAIL: email,
      PAPERFORGE_ADMIN_PASSWORD: password,
    }),
    r,
  );
  expect(auth.authenticate(previous.token)).toBeUndefined();
  expect(auth.authenticate(second.token)).toBeUndefined();
  expect(await auth.login(old)).toBeUndefined();
  expect(await auth.login(other)).toBeUndefined();
  expect(await auth.login({ email, password })).toMatchObject({ user: { id: previous.user.id } });
});
