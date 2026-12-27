import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  AuthUserSchema,
  AdminUserSummarySchema,
  AdminUserUpdateSchema,
  CourseSchema,
  CourseCreateSchema,
  CourseUpdateSchema,
  type CourseCreate,
  type CourseUpdate,
  type AdminUserUpdate,
  type AuthUser,
  type AdminDiagnostics,
} from "@paperforge/shared";
import { PrivateFileKeySchema, type openPrivateStorage } from "../storage/index.js";
import { contentTables, currentOwnerId, owned } from "./ownership.js";
import { currentTimestamp, nextRevision } from "./document-revisions.js";

export type RemovalStorage = Pick<
  ReturnType<typeof openPrivateStorage>,
  "prepareOriginalRemoval" | "prepareVisualRemoval"
>;
export class DuplicateEmailError extends Error {}
export class DuplicateCourseCodeError extends Error {}
export const LOCKED_PASSWORD_HASH = "locked";
export class AccountGuardError extends Error {
  constructor(readonly reason: "self" | "last-admin" | "access") {
    super(
      {
        self: "You cannot remove or restrict your own account.",
        "last-admin": "At least one active administrator is required.",
        access: "Administrator access required.",
      }[reason],
    );
  }
}

function transaction<T>(db: DatabaseSync, fn: () => T) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
  }
}

const userFields =
  "u.id,u.email,u.display_name AS displayName,u.role,u.disabled,u.created_at AS createdAt,u.updated_at AS updatedAt";
const courseFields = "id,code,title,description,created_at AS createdAt,updated_at AS updatedAt";
const activeAdmin = "role='admin' AND disabled=0 AND password_hash<>?";
const counts = `(SELECT count(*) FROM courses WHERE owner_user_id=u.id) AS courses,
 (SELECT count(*) FROM source_documents WHERE owner_user_id=u.id) AS sources,
 (SELECT count(*) FROM assessments WHERE owner_user_id=u.id) AS assessments,
 (SELECT count(*) FROM slide_decks WHERE owner_user_id=u.id) AS slideDecks`;
function user(row: Record<string, unknown>) {
  return AuthUserSchema.parse({ ...row, disabled: row.disabled === 1 });
}
function summary({ courses, sources, assessments, slideDecks, ...row }: Record<string, unknown>) {
  return AdminUserSummarySchema.parse({
    ...user(row),
    counts: { courses, sources, assessments, slideDecks },
  });
}

function erase(db: DatabaseSync, id: string, storage?: RemovalStorage) {
  const sources = "SELECT id FROM source_documents WHERE owner_user_id=?";
  const removals: (() => boolean)[] = [];
  for (const { original_file_key: key } of db
    .prepare(
      "SELECT original_file_key FROM source_documents WHERE owner_user_id=? AND original_file_key IS NOT NULL",
    )
    .all(id)) {
    if (!storage) throw new Error("Private storage unavailable.");
    const remove = storage.prepareOriginalRemoval(PrivateFileKeySchema.parse(key));
    if (remove) removals.push(remove);
  }
  for (const { storage_key: key } of db
    .prepare(`SELECT storage_key FROM source_visual_assets WHERE source_id IN (${sources})`)
    .all(id)) {
    if (!storage) throw new Error("Private storage unavailable.");
    const remove = storage.prepareVisualRemoval(PrivateFileKeySchema.parse(key));
    if (remove) removals.push(remove);
  }
  // The marker is removed by the users FK cascade, or by rollback. Never commit it.
  db.prepare("INSERT INTO account_erasures(user_id) VALUES(?)").run(id);
  db.prepare(
    "DELETE FROM exam_assessment_provenance WHERE assessment_id IN (SELECT id FROM assessments WHERE owner_user_id=?)",
  ).run(id);
  db.prepare(
    "DELETE FROM exam_blueprint_confirmations WHERE blueprint_id IN (SELECT id FROM exam_blueprints WHERE owner_user_id=?)",
  ).run(id);
  db.prepare(
    `UPDATE ai_usage_attempts SET finalized_source_id=NULL WHERE finalized_source_id IN (${sources})`,
  ).run(id);
  db.prepare(`DELETE FROM source_visual_assets WHERE source_id IN (${sources})`).run(id);
  for (const table of [
    "assessments",
    "slide_decks",
    "exam_blueprints",
    "exam_blueprint_drafts",
    "source_documents",
  ]) {
    db.prepare(`DELETE FROM ${table} WHERE owner_user_id=?`).run(id);
  }
  db.prepare("DELETE FROM users WHERE id=?").run(id);
  return removals;
}

export function createAccountRepositories(db: DatabaseSync, storage?: RemovalStorage) {
  function byEmail(email: string) {
    const row = db
      .prepare(`SELECT ${userFields},password_hash FROM users u WHERE email=?`)
      .get(email);
    if (!row) return;
    const { password_hash, ...fields } = row;
    return { user: user(fields), passwordHash: String(password_hash) };
  }
  function create(
    input: Pick<AuthUser, "displayName" | "email" | "role"> & { passwordHash: string },
  ) {
    const now = new Date().toISOString();
    const record = AuthUserSchema.parse({
      id: randomUUID(),
      email: input.email,
      displayName: input.displayName,
      role: input.role,
      disabled: false,
      createdAt: now,
      updatedAt: now,
    });
    if (
      !db
        .prepare(
          "INSERT INTO users(id,email,display_name,password_hash,role,created_at,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(email) DO NOTHING",
        )
        .run(record.id, record.email, record.displayName, input.passwordHash, record.role, now, now)
        .changes
    )
      throw new DuplicateEmailError();
    return record;
  }
  function guard(id: string, patch?: AdminUserUpdate) {
    const actor = currentOwnerId();
    if (
      actor !== null &&
      !db
        .prepare(`SELECT 1 FROM users WHERE id=? AND ${activeAdmin}`)
        .get(actor, LOCKED_PASSWORD_HASH)
    )
      throw new AccountGuardError("access");
    const row = db.prepare("SELECT role,disabled,password_hash FROM users WHERE id=?").get(id);
    if (!row) return false;
    if (!patch || patch.disabled || (row.role === "admin" && patch.role === "educator")) {
      if (actor === id) throw new AccountGuardError("self");
      if (
        row.role === "admin" &&
        row.disabled === 0 &&
        row.password_hash !== LOCKED_PASSWORD_HASH &&
        !db
          .prepare(`SELECT 1 FROM users WHERE id<>? AND ${activeAdmin}`)
          .get(id, LOCKED_PASSWORD_HASH)
      )
        throw new AccountGuardError("last-admin");
    }
    return true;
  }
  const users = {
    byEmail,
    create,
    list() {
      return db
        .prepare(`SELECT ${userFields},${counts} FROM users u ORDER BY email`)
        .all()
        .map(summary);
    },
    diagnosticsCounts() {
      return db
        .prepare(
          `SELECT count(*) AS users,count(*) FILTER(WHERE role='admin') AS admins,count(*) FILTER(WHERE role='educator') AS educators,
 (SELECT count(*) FROM courses) AS courses,(SELECT count(*) FROM assessments) AS assessments,(SELECT count(*) FROM slide_decks) AS slideDecks,(SELECT count(*) FROM source_documents) AS sources FROM users`,
        )
        .get() as AdminDiagnostics["counts"];
    },
    update(id: string, input: AdminUserUpdate) {
      const patch = AdminUserUpdateSchema.parse(input);
      return transaction(db, () => {
        if (!guard(id, patch)) return;
        db.prepare(
          "UPDATE users SET display_name=coalesce(?,display_name), role=coalesce(?,role),disabled=coalesce(?,disabled),updated_at=? WHERE id=?",
        ).run(
          patch.displayName ?? null,
          patch.role ?? null,
          patch.disabled === undefined ? null : Number(patch.disabled),
          new Date().toISOString(),
          id,
        );
        if (patch.disabled) db.prepare("DELETE FROM sessions WHERE user_id=?").run(id);
        return summary(
          db.prepare(`SELECT ${userFields},${counts} FROM users u WHERE u.id=?`).get(id)!,
        );
      });
    },
    delete(id: string) {
      const removals = transaction(db, () => (guard(id) ? erase(db, id, storage) : undefined));
      if (!removals) return false;
      const failures: unknown[] = [];
      for (const remove of removals) {
        try {
          if (!remove()) failures.push(new Error("File removal failed."));
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length)
        throw new AggregateError(failures, "Account deleted but file cleanup was incomplete.");
      return true;
    },
    seed(
      admin: { email?: string; passwordHash?: string; reset: boolean },
      educator?: { email: string; passwordHash: string },
      replacements: readonly { id: string; previousHash: string; passwordHash: string }[] = [],
    ) {
      const owner = transaction(db, () => {
        for (const { id, previousHash, passwordHash } of replacements) {
          const { changes } = db
            .prepare("UPDATE users SET password_hash=?,updated_at=? WHERE id=? AND password_hash=?")
            .run(passwordHash, new Date().toISOString(), id, previousHash);
          if (changes) db.prepare("DELETE FROM sessions WHERE user_id=?").run(id);
        }
        if (educator && educator.email === admin.email)
          throw new Error("The development educator must have a separate educator account.");
        if (
          !admin.passwordHash &&
          !db.prepare(`SELECT 1 FROM users WHERE ${activeAdmin}`).get(LOCKED_PASSWORD_HASH)
        )
          return;
        const existing = admin.email ? byEmail(admin.email) : undefined;
        let id = existing?.user.id;
        if (!admin.email) {
          const active = db
            .prepare(`SELECT id FROM users WHERE ${activeAdmin} ORDER BY created_at,id LIMIT 1`)
            .get(LOCKED_PASSWORD_HASH);
          if (!active) return;
          id = String(active.id);
        } else if (!existing) {
          if (!admin.passwordHash) return;
          id = create({
            email: admin.email,
            passwordHash: admin.passwordHash,
            displayName: "Admin",
            role: "admin",
          }).id;
        } else {
          const reset =
            (admin.reset && admin.passwordHash !== existing.passwordHash) ||
            existing.user.role !== "admin" ||
            existing.passwordHash === LOCKED_PASSWORD_HASH;
          if (reset && !admin.passwordHash) return;
          if (reset || existing.user.disabled) {
            db.prepare(
              "UPDATE users SET disabled=0,role='admin',password_hash=coalesce(?,password_hash),updated_at=? WHERE id=?",
            ).run(reset ? admin.passwordHash! : null, new Date().toISOString(), existing.user.id);
            db.prepare("DELETE FROM sessions WHERE user_id=?").run(existing.user.id);
          }
        }
        if (!id) return;
        if (educator) {
          const previous = byEmail(educator.email);
          if (!previous) create({ ...educator, role: "educator", displayName: "Educator" });
          else if (previous.passwordHash !== educator.passwordHash || previous.user.disabled) {
            db.prepare("UPDATE users SET disabled=0,password_hash=?,updated_at=? WHERE id=?").run(
              educator.passwordHash,
              new Date().toISOString(),
              previous.user.id,
            );
            db.prepare("DELETE FROM sessions WHERE user_id=?").run(previous.user.id);
          }
        }
        for (const table of contentTables)
          db.prepare(`UPDATE ${table} SET owner_user_id=? WHERE owner_user_id IS NULL`).run(id);
        return id;
      });
      if (!owner)
        throw new Error(
          "Configure PAPERFORGE_ADMIN_EMAIL and PAPERFORGE_ADMIN_PASSWORD to initialize an active administrator.",
        );
      return owner;
    },
  };

  const sessions = {
    create(userId: string, passwordHash: string, tokenHash: string, expiresAt: string) {
      // Re-check the exact credential after asynchronous verification, including concurrent promotion.
      return (
        db
          .prepare(
            "INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at) SELECT ?,id,?,?,? FROM users WHERE id=? AND disabled=0 AND password_hash=?",
          )
          .run(randomUUID(), tokenHash, expiresAt, new Date().toISOString(), userId, passwordHash)
          .changes === 1
      );
    },
    get(tokenHash: string) {
      const row = db
        .prepare(
          `SELECT ${userFields} FROM sessions s JOIN users u ON u.id=s.user_id WHERE token_hash=? AND expires_at>? AND u.disabled=0`,
        )
        .get(tokenHash, new Date().toISOString());
      return row && user(row);
    },
    delete(tokenHash: string) {
      db.prepare("DELETE FROM sessions WHERE token_hash=?").run(tokenHash);
    },
    prune() {
      db.prepare("DELETE FROM sessions WHERE expires_at<=?").run(new Date().toISOString());
    },
  };
  function cascade(owner: string, oldCode: string, code: string | null) {
    for (const table of contentTables) {
      const stamp =
        table === "assessments" || table === "slide_decks" ? nextRevision : currentTimestamp;
      db.prepare(
        `UPDATE ${table} SET course_code=?,updated_at=${stamp} WHERE owner_user_id=? AND course_code=? COLLATE NOCASE`,
      ).run(code, owner, oldCode);
    }
  }
  function courseWrite<T>(fn: () => T) {
    try {
      return transaction(db, fn);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes("UNIQUE constraint failed: courses.owner_user_id, courses.code")
      )
        throw new DuplicateCourseCodeError();
      throw error;
    }
  }
  function findCourse(id: string) {
    return db.prepare(`SELECT owner_user_id,code FROM courses WHERE id=? AND ${owned}`).get(id);
  }
  const courses = {
    list() {
      return db
        .prepare(`SELECT ${courseFields} FROM courses WHERE ${owned} ORDER BY code COLLATE NOCASE`)
        .all()
        .map((row) => CourseSchema.parse(row));
    },
    create(input: CourseCreate) {
      const { code, title, description } = CourseCreateSchema.parse(input);
      const now = new Date().toISOString();
      return courseWrite(() =>
        CourseSchema.parse(
          db
            .prepare(
              `INSERT INTO courses(id,owner_user_id,code,title,description,created_at,updated_at) VALUES(?,pf_owner(),?,?,?,?,?) RETURNING ${courseFields}`,
            )
            .get(randomUUID(), code, title, description ?? "", now, now),
        ),
      );
    },
    update(id: string, input: CourseUpdate) {
      const patch = CourseUpdateSchema.parse(input);
      return courseWrite(() => {
        const row = findCourse(id);
        if (!row) return;
        const course = CourseSchema.parse(
          db
            .prepare(
              `UPDATE courses SET code=coalesce(?,code),title=coalesce(?,title),description=coalesce(?,description),updated_at=? WHERE id=? AND ${owned} RETURNING ${courseFields}`,
            )
            .get(
              patch.code ?? null,
              patch.title ?? null,
              patch.description ?? null,
              new Date().toISOString(),
              id,
            ),
        );
        if (course.code !== row.code)
          cascade(String(row.owner_user_id), String(row.code), course.code);
        return course;
      });
    },
    delete(id: string) {
      return transaction(db, () => {
        const row = findCourse(id);
        if (!row) return false;
        cascade(String(row.owner_user_id), String(row.code), null);
        return db.prepare(`DELETE FROM courses WHERE id=? AND ${owned}`).run(id).changes === 1;
      });
    },
  };
  return { users, sessions, courses };
}
