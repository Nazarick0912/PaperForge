import { DatabaseSync } from "node:sqlite";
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
      close: () => database.close(),
    };
  } catch (error) {
    database.close();
    throw error;
  }
}
