import { AsyncLocalStorage } from "node:async_hooks";
import type { DatabaseSync } from "node:sqlite";

const ownership = new AsyncLocalStorage<{ userId: string }>();
export function runAsOwner<T>(userId: string, fn: () => T): T {
  return ownership.run({ userId }, fn);
}
export function currentOwnerId(): string | null {
  return ownership.getStore()?.userId ?? null;
}

export function ownerKey(id: string): string {
  return JSON.stringify([currentOwnerId(), id]);
}

export class RecordOwnershipConflictError extends Error {
  constructor() {
    super("Record not found.");
  }
}

// Evaluate at statement execution, never at repository construction or prepare time.
const configured = new WeakSet<DatabaseSync>();
export function configureOwnership(db: DatabaseSync) {
  if (!configured.has(db)) {
    db.function("pf_owner", { directOnly: true }, currentOwnerId);
    configured.add(db);
  }
}

export const owned = "(pf_owner() IS NULL OR owner_user_id = pf_owner())";

export const contentTables = [
  "assessments",
  "slide_decks",
  "source_documents",
  "exam_blueprints",
  "exam_blueprint_drafts",
] as const;
export type ContentTable = (typeof contentTables)[number];

export function rejectForeignId(db: DatabaseSync, table: ContentTable, id: string) {
  if (
    currentOwnerId() !== null &&
    db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND owner_user_id IS NOT pf_owner()`).get(id)
  ) {
    throw new RecordOwnershipConflictError();
  }
}
