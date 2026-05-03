import Database from "better-sqlite3";

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  const rows = db.pragma(`table_info(${table})`) as Array<{ name: string }>;
  return rows.some((row) => row.name === column);
}

function ensureColumn(db: Database.Database, table: string, column: string, definition: string): void {
  if (!hasColumn(db, table, column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function backfillJobTypes(db: Database.Database): void {
  db.exec(`
    UPDATE job_runs
    SET job_type = 'fetch'
    WHERE job_type IS NULL
      AND status = 'fetched';

    UPDATE job_runs
    SET job_type = 'digest'
    WHERE job_type IS NULL
      AND status IN ('success', 'unchanged');
  `);
}

function migrateDigestKindTables(db: Database.Database): void {
  if (!hasColumn(db, "digests", "digest_kind")) {
    db.pragma("foreign_keys = OFF");
    db.exec(`
      BEGIN;

      ALTER TABLE digests RENAME TO digests_old;
      CREATE TABLE digests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        digest_kind TEXT NOT NULL DEFAULT 'daily',
        digest_date TEXT NOT NULL,
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        revision INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        item_count INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(digest_kind, digest_date, revision)
      );
      INSERT INTO digests (
        id, digest_kind, digest_date, period_start, period_end, revision, content_hash, item_count, created_at
      )
      SELECT id, 'daily', digest_date, digest_date, digest_date, revision, content_hash, item_count, created_at
      FROM digests_old;

      ALTER TABLE digest_entries RENAME TO digest_entries_old;
      CREATE TABLE digest_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        digest_id INTEGER NOT NULL REFERENCES digests(id) ON DELETE CASCADE,
        rank INTEGER NOT NULL,
        title TEXT NOT NULL,
        short_summary TEXT NOT NULL,
        long_summary TEXT NOT NULL,
        why_it_matters TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        canonical_url TEXT NOT NULL,
        source_links_json TEXT NOT NULL,
        UNIQUE(digest_id, rank)
      );
      INSERT INTO digest_entries
      SELECT * FROM digest_entries_old;

      DROP TABLE digest_entries_old;
      DROP TABLE digests_old;
      COMMIT;
    `);
    db.pragma("foreign_keys = ON");
  }

  if (!hasColumn(db, "clusters", "digest_kind")) {
    db.pragma("foreign_keys = OFF");
    db.exec(`
      BEGIN;

      ALTER TABLE clusters RENAME TO clusters_old;
      CREATE TABLE clusters (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        digest_kind TEXT NOT NULL DEFAULT 'daily',
        digest_date TEXT NOT NULL,
        cluster_key TEXT NOT NULL,
        title TEXT NOT NULL,
        canonical_url TEXT NOT NULL,
        category TEXT NOT NULL,
        score REAL NOT NULL,
        published_at TEXT NOT NULL,
        source_links_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(digest_kind, digest_date, cluster_key)
      );
      INSERT INTO clusters (
        id, digest_kind, digest_date, cluster_key, title, canonical_url, category, score, published_at, source_links_json, created_at
      )
      SELECT id, 'daily', digest_date, cluster_key, title, canonical_url, category, score, published_at, source_links_json, created_at
      FROM clusters_old;

      ALTER TABLE cluster_items RENAME TO cluster_items_old;
      CREATE TABLE cluster_items (
        cluster_id INTEGER NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
        raw_item_id INTEGER NOT NULL REFERENCES raw_items(id) ON DELETE CASCADE,
        PRIMARY KEY (cluster_id, raw_item_id)
      );
      INSERT INTO cluster_items
      SELECT * FROM cluster_items_old;

      DROP TABLE cluster_items_old;
      DROP TABLE clusters_old;
      COMMIT;
    `);
    db.pragma("foreign_keys = ON");
  }
}

export function openDatabase(filename: string): Database.Database {
  const db = new Database(filename);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  db.exec(`
    CREATE TABLE IF NOT EXISTS sources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      feed_url TEXT NOT NULL,
      category TEXT NOT NULL,
      weight INTEGER NOT NULL,
      extract_mode TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS raw_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id TEXT NOT NULL,
      guid TEXT NOT NULL,
      canonical_url TEXT NOT NULL UNIQUE,
      source_url TEXT NOT NULL,
      title TEXT NOT NULL,
      published_at TEXT NOT NULL,
      content_text TEXT NOT NULL,
      source_name TEXT NOT NULL,
      source_category TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS article_summaries (
      raw_item_id INTEGER PRIMARY KEY REFERENCES raw_items(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      short_summary TEXT NOT NULL,
      long_summary TEXT NOT NULL,
      why_it_matters TEXT NOT NULL,
      tags_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS clusters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      digest_kind TEXT NOT NULL DEFAULT 'daily',
      digest_date TEXT NOT NULL,
      cluster_key TEXT NOT NULL,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      category TEXT NOT NULL,
      score REAL NOT NULL,
      published_at TEXT NOT NULL,
      source_links_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(digest_kind, digest_date, cluster_key)
    );

    CREATE TABLE IF NOT EXISTS cluster_items (
      cluster_id INTEGER NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
      raw_item_id INTEGER NOT NULL REFERENCES raw_items(id) ON DELETE CASCADE,
      PRIMARY KEY (cluster_id, raw_item_id)
    );

    CREATE TABLE IF NOT EXISTS digests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      digest_kind TEXT NOT NULL DEFAULT 'daily',
      digest_date TEXT NOT NULL,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      revision INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      item_count INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(digest_kind, digest_date, revision)
    );

    CREATE TABLE IF NOT EXISTS digest_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      digest_id INTEGER NOT NULL REFERENCES digests(id) ON DELETE CASCADE,
      rank INTEGER NOT NULL,
      title TEXT NOT NULL,
      short_summary TEXT NOT NULL,
      long_summary TEXT NOT NULL,
      why_it_matters TEXT NOT NULL,
      tags_json TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      source_links_json TEXT NOT NULL,
      UNIQUE(digest_id, rank)
    );

    CREATE TABLE IF NOT EXISTS job_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      status TEXT NOT NULL,
      summary TEXT,
      error_text TEXT,
      created_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS job_run_source_results (
      job_run_id INTEGER NOT NULL REFERENCES job_runs(id) ON DELETE CASCADE,
      source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      item_count INTEGER NOT NULL DEFAULT 0,
      error_text TEXT,
      PRIMARY KEY (job_run_id, source_id)
    );

    CREATE TABLE IF NOT EXISTS user_provider_settings (
      user_id TEXT PRIMARY KEY,
      encrypted_payload TEXT NOT NULL,
      display_base_url TEXT NOT NULL,
      display_model TEXT NOT NULL,
      api_key_last4 TEXT NOT NULL,
      validation_status TEXT NOT NULL,
      validation_checked_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  migrateDigestKindTables(db);
  ensureColumn(db, "job_runs", "job_type", "TEXT");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_job_runs_job_type_id
    ON job_runs(job_type, id DESC);

    CREATE INDEX IF NOT EXISTS idx_job_run_source_results_job_run_id
    ON job_run_source_results(job_run_id);

    CREATE INDEX IF NOT EXISTS idx_user_provider_settings_updated_at
    ON user_provider_settings(updated_at DESC);
  `);
  backfillJobTypes(db);

  return db;
}
