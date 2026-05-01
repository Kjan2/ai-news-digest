import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { openDatabase } from "../src/lib/db/database.js";
import { decryptProviderConfig, encryptProviderConfig } from "../src/lib/providerSettings.js";

test("openDatabase adds the new job metadata tables and backfills legacy job types", () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "ai-news-digest-db-"));
  const filename = path.join(tempDir, "legacy.sqlite");
  const legacyDb = new Database(filename);

  legacyDb.exec(`
    CREATE TABLE job_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      status TEXT NOT NULL,
      summary TEXT,
      error_text TEXT,
      created_count INTEGER NOT NULL DEFAULT 0
    );
  `);
  legacyDb
    .prepare(`
      INSERT INTO job_runs (started_at, finished_at, status, summary, created_count)
      VALUES (?, ?, ?, ?, ?)
    `)
    .run("2026-04-29T10:00:00.000Z", "2026-04-29T10:05:00.000Z", "fetched", "Fetched legacy rows.", 4);
  legacyDb
    .prepare(`
      INSERT INTO job_runs (started_at, finished_at, status, summary, created_count)
      VALUES (?, ?, ?, ?, ?)
    `)
    .run("2026-04-29T11:00:00.000Z", "2026-04-29T11:05:00.000Z", "success", "Built legacy digest.", 8);
  legacyDb.close();

  const db = openDatabase(filename);
  try {
    const columns = db.pragma("table_info(job_runs)") as Array<{ name: string }>;
    assert.ok(columns.some((column) => column.name === "job_type"));

    const rows = db
      .prepare("SELECT status, job_type FROM job_runs ORDER BY id ASC")
      .all() as Array<{ status: string; job_type: string | null }>;
    assert.deepEqual(rows, [
      { status: "fetched", job_type: "fetch" },
      { status: "success", job_type: "digest" }
    ]);

    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'job_run_source_results'")
      .get() as { name: string } | undefined;
    assert.equal(table?.name, "job_run_source_results");

    const providerTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'user_provider_settings'")
      .get() as { name: string } | undefined;
    assert.equal(providerTable?.name, "user_provider_settings");
  } finally {
    db.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("encrypted provider payloads round-trip and do not store plaintext api keys", () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "ai-news-digest-db-"));
  const filename = path.join(tempDir, "provider.sqlite");
  const db = openDatabase(filename);

  try {
    const secret = "test-secret";
    const provider = {
      baseUrl: "https://user-provider.example/v1",
      apiKey: "super-secret-api-key",
      model: "custom-model"
    };
    const encryptedPayload = encryptProviderConfig(provider, secret);
    const decrypted = decryptProviderConfig(encryptedPayload, secret);
    assert.deepEqual(decrypted, provider);

    db.prepare(`
      INSERT INTO user_provider_settings (
        user_id,
        encrypted_payload,
        display_base_url,
        display_model,
        api_key_last4,
        validation_status,
        validation_checked_at,
        created_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "alice",
      encryptedPayload,
      provider.baseUrl,
      provider.model,
      provider.apiKey.slice(-4),
      "valid",
      "2026-04-29T10:00:00.000Z",
      "2026-04-29T10:00:00.000Z",
      "2026-04-29T10:00:00.000Z"
    );

    const row = db.prepare("SELECT * FROM user_provider_settings WHERE user_id = ?").get("alice") as Record<string, string>;
    const serialized = JSON.stringify(row);
    assert.ok(serialized.includes(provider.baseUrl));
    assert.ok(serialized.includes(provider.model));
    assert.ok(serialized.includes(provider.apiKey.slice(-4)));
    assert.ok(!serialized.includes(provider.apiKey));
  } finally {
    db.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
});
