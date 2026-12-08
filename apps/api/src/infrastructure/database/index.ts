import { DatabaseSync } from "node:sqlite";
import type { SourceDocument } from "@paperforge/shared";
import { openPrivateStorage } from "../storage/index.js";
import { migrate } from "./migrations.js";
import { createRepositories } from "./repositories.js";

export function openLocalPersistence(repositoryRoot: string, dataDir?: string) {
  const storage = openPrivateStorage(repositoryRoot, dataDir);
  const database = new DatabaseSync(storage.databasePath, { timeout: 1000 });
  try {
    migrate(database);
    const repositories = createRepositories(database, storage.sources.exists);
    return {
      repositories,
      sourceFiles: storage.sources,
      artifacts: storage.artifacts,
      persistPdfImport(
        document: SourceDocument,
        content: Uint8Array,
        checkDeadline: () => void,
      ): void {
        const original = storage.writeSourceImport(content);
        try {
          checkDeadline();
          repositories.sources.save(document, original.key);
        } catch (error) {
          if (
            !repositories.sources.reconcileFailedImport(
              document,
              original.key,
              original.removeIfOwned,
            )
          ) {
            throw error;
          }
        }
      },
      close: () => database.close(),
    };
  } catch (error) {
    database.close();
    throw error;
  }
}
