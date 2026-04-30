import { mkdirSync } from "node:fs";
import { sources } from "../../config/sources.js";
import { openDatabase } from "./db/database.js";
import { Repository } from "./db/repository.js";
import type { RuntimeEnv, SourceConfig } from "./types.js";
import { loadEnv } from "./utils/env.js";

export interface RuntimeContext {
  env: RuntimeEnv;
  db: ReturnType<typeof openDatabase>;
  repo: Repository;
  sources: SourceConfig[];
}

export function createRuntime(overrides?: Partial<RuntimeEnv>): RuntimeContext {
  const env = {
    ...loadEnv(),
    ...overrides
  };
  mkdirSync(env.dataDir, { recursive: true });
  mkdirSync(env.backupDir, { recursive: true });
  const db = openDatabase(env.dbPath);
  const repo = new Repository(db);
  repo.syncSources(sources);
  return {
    env,
    db,
    repo,
    sources
  };
}
