import Database from "better-sqlite3";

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
      digest_date TEXT NOT NULL,
      cluster_key TEXT NOT NULL,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      category TEXT NOT NULL,
      score REAL NOT NULL,
      published_at TEXT NOT NULL,
      source_links_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(digest_date, cluster_key)
    );

    CREATE TABLE IF NOT EXISTS cluster_items (
      cluster_id INTEGER NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
      raw_item_id INTEGER NOT NULL REFERENCES raw_items(id) ON DELETE CASCADE,
      PRIMARY KEY (cluster_id, raw_item_id)
    );

    CREATE TABLE IF NOT EXISTS digests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      digest_date TEXT NOT NULL,
      revision INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      item_count INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(digest_date, revision)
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
  `);

  return db;
}
