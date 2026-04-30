import type Database from "better-sqlite3";
import type {
  ArticleListItem,
  ArticleSummaryRecord,
  DigestEntryRecord,
  DigestRecord,
  JobRunRecord,
  RawItem,
  SourceConfig,
  StoredRawItem,
  StoryCluster
} from "../types.js";

interface DigestRow {
  id: number;
  digest_date: string;
  revision: number;
  content_hash: string;
  created_at: string;
}

export class Repository {
  constructor(private readonly db: Database.Database) {}

  private mapArticleSummary(row: {
    raw_item_id: number;
    title: string;
    short_summary: string;
    long_summary: string;
    why_it_matters: string;
    tags_json: string;
    created_at: string;
    updated_at: string;
  }): ArticleSummaryRecord {
    return {
      rawItemId: row.raw_item_id,
      title: row.title,
      shortSummary: row.short_summary,
      longSummary: row.long_summary,
      whyItMatters: row.why_it_matters,
      tags: JSON.parse(row.tags_json) as string[],
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  private mapArticleRow(row: {
    id: number;
    source_id: string;
    guid: string;
    canonical_url: string;
    source_url: string;
    title: string;
    published_at: string;
    content_text: string;
    source_name: string;
    source_category: StoredRawItem["sourceCategory"];
    created_at: string;
    summary_title: string | null;
    summary_short_summary: string | null;
    summary_long_summary: string | null;
    summary_why_it_matters: string | null;
    summary_tags_json: string | null;
    summary_created_at: string | null;
    summary_updated_at: string | null;
  }): ArticleListItem {
    return {
      id: row.id,
      sourceId: row.source_id,
      guid: row.guid,
      canonicalUrl: row.canonical_url,
      sourceUrl: row.source_url,
      title: row.title,
      publishedAt: row.published_at,
      contentText: row.content_text,
      sourceName: row.source_name,
      sourceCategory: row.source_category,
      createdAt: row.created_at,
      summary: row.summary_title && row.summary_short_summary && row.summary_long_summary && row.summary_why_it_matters && row.summary_tags_json && row.summary_created_at && row.summary_updated_at
        ? this.mapArticleSummary({
            raw_item_id: row.id,
            title: row.summary_title,
            short_summary: row.summary_short_summary,
            long_summary: row.summary_long_summary,
            why_it_matters: row.summary_why_it_matters,
            tags_json: row.summary_tags_json,
            created_at: row.summary_created_at,
            updated_at: row.summary_updated_at
          })
        : null
    };
  }

  syncSources(sources: SourceConfig[]): void {
    const now = new Date().toISOString();
    const statement = this.db.prepare(`
      INSERT INTO sources (id, name, feed_url, category, weight, extract_mode, enabled, updated_at)
      VALUES (@id, @name, @feedUrl, @category, @weight, @extractMode, @enabled, @updatedAt)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        feed_url = excluded.feed_url,
        category = excluded.category,
        weight = excluded.weight,
        extract_mode = excluded.extract_mode,
        enabled = excluded.enabled,
        updated_at = excluded.updated_at
    `);

    const transaction = this.db.transaction((items: SourceConfig[]) => {
      for (const item of items) {
        statement.run({
          id: item.id,
          name: item.name,
          feedUrl: item.feedUrl,
          category: item.category,
          weight: item.weight,
          extractMode: item.extractMode,
          enabled: item.enabled ? 1 : 0,
          updatedAt: now
        });
      }
    });

    transaction(sources);
  }

  createJobRun(startedAt: string): number {
    const result = this.db
      .prepare("INSERT INTO job_runs (started_at, status) VALUES (?, ?)")
      .run(startedAt, "running");

    return Number(result.lastInsertRowid);
  }

  finishJobRun(jobRunId: number, status: string, summary: string, createdCount: number, errorText?: string): void {
    this.db
      .prepare(`
        UPDATE job_runs
        SET finished_at = ?, status = ?, summary = ?, error_text = ?, created_count = ?
        WHERE id = ?
      `)
      .run(new Date().toISOString(), status, summary, errorText ?? null, createdCount, jobRunId);
  }

  markRunningJobsAsInterrupted(): void {
    this.db
      .prepare(`
        UPDATE job_runs
        SET finished_at = ?, status = ?, summary = COALESCE(summary, ?), error_text = COALESCE(error_text, ?)
        WHERE status = 'running'
      `)
      .run(
        new Date().toISOString(),
        "interrupted",
        "Previous run was interrupted before completion.",
        "Recovered from stale process state."
      );
  }

  recordRawItems(items: RawItem[]): Map<string, number> {
    const statement = this.db.prepare(`
      INSERT INTO raw_items (
        source_id, guid, canonical_url, source_url, title, published_at, content_text, source_name, source_category, created_at
      )
      VALUES (
        @sourceId, @guid, @canonicalUrl, @sourceUrl, @title, @publishedAt, @contentText, @sourceName, @sourceCategory, @createdAt
      )
      ON CONFLICT(canonical_url) DO UPDATE SET
        source_id = excluded.source_id,
        guid = excluded.guid,
        source_url = excluded.source_url,
        title = excluded.title,
        published_at = excluded.published_at,
        content_text = excluded.content_text,
        source_name = excluded.source_name,
        source_category = excluded.source_category
    `);

    const transaction = this.db.transaction((rows: RawItem[]) => {
      for (const item of rows) {
        statement.run({
          ...item,
          createdAt: new Date().toISOString()
        });
      }
    });
    transaction(items);

    const ids = new Map<string, number>();
    const selectId = this.db.prepare("SELECT id FROM raw_items WHERE canonical_url = ?");
    for (const item of items) {
      const row = selectId.get(item.canonicalUrl) as { id: number } | undefined;
      if (row) {
        ids.set(item.canonicalUrl, row.id);
      }
    }
    return ids;
  }

  replaceClusters(digestDate: string, clusters: StoryCluster[], rawItemIdsByUrl: Map<string, number>): void {
    const deleteClusterItems = this.db.prepare(`
      DELETE FROM cluster_items
      WHERE cluster_id IN (SELECT id FROM clusters WHERE digest_date = ?)
    `);
    const deleteClusters = this.db.prepare("DELETE FROM clusters WHERE digest_date = ?");
    const insertCluster = this.db.prepare(`
      INSERT INTO clusters (
        digest_date, cluster_key, title, canonical_url, category, score, published_at, source_links_json, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertClusterItem = this.db.prepare(`
      INSERT OR IGNORE INTO cluster_items (cluster_id, raw_item_id)
      VALUES (?, ?)
    `);

    const transaction = this.db.transaction(() => {
      deleteClusterItems.run(digestDate);
      deleteClusters.run(digestDate);

      for (const cluster of clusters) {
        const result = insertCluster.run(
          digestDate,
          cluster.key,
          cluster.title,
          cluster.canonicalUrl,
          cluster.category,
          cluster.score,
          cluster.publishedAt,
          JSON.stringify(cluster.sourceLinks),
          new Date().toISOString()
        );
        const clusterId = Number(result.lastInsertRowid);
        for (const item of cluster.items) {
          const rawItemId = rawItemIdsByUrl.get(item.canonicalUrl);
          if (rawItemId) {
            insertClusterItem.run(clusterId, rawItemId);
          }
        }
      }
    });

    transaction();
  }

  saveDigest(digestDate: string, entries: DigestEntryRecord[], contentHash: string): { changed: boolean; id: number; revision: number } {
    const latest = this.db
      .prepare(`
        SELECT id, revision, content_hash
        FROM digests
        WHERE digest_date = ?
        ORDER BY revision DESC
        LIMIT 1
      `)
      .get(digestDate) as { id: number; revision: number; content_hash: string } | undefined;

    if (latest && latest.content_hash === contentHash) {
      return {
        changed: false,
        id: latest.id,
        revision: latest.revision
      };
    }

    const revision = latest ? latest.revision + 1 : 1;
    const insertDigest = this.db.prepare(`
      INSERT INTO digests (digest_date, revision, content_hash, item_count, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    const insertEntry = this.db.prepare(`
      INSERT INTO digest_entries (
        digest_id, rank, title, short_summary, long_summary, why_it_matters, tags_json, canonical_url, source_links_json
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const transaction = this.db.transaction(() => {
      const digestResult = insertDigest.run(
        digestDate,
        revision,
        contentHash,
        entries.length,
        new Date().toISOString()
      );
      const digestId = Number(digestResult.lastInsertRowid);

      for (const entry of entries) {
        insertEntry.run(
          digestId,
          entry.rank,
          entry.title,
          entry.shortSummary,
          entry.longSummary,
          entry.whyItMatters,
          JSON.stringify(entry.tags),
          entry.canonicalUrl,
          JSON.stringify(entry.sourceLinks)
        );
      }

      return digestId;
    });

    const digestId = transaction();
    return {
      changed: true,
      id: digestId,
      revision
    };
  }

  getLatestDigest(): DigestRecord | null {
    const row = this.db
      .prepare(`
        SELECT id, digest_date, revision, content_hash, created_at
        FROM digests
        ORDER BY digest_date DESC, revision DESC
        LIMIT 1
      `)
      .get() as DigestRow | undefined;

    return row ? this.mapDigest(row) : null;
  }

  getDigestByDate(digestDate: string): DigestRecord | null {
    const row = this.db
      .prepare(`
        SELECT id, digest_date, revision, content_hash, created_at
        FROM digests
        WHERE digest_date = ?
        ORDER BY revision DESC
        LIMIT 1
      `)
      .get(digestDate) as DigestRow | undefined;

    return row ? this.mapDigest(row) : null;
  }

  listArchiveDates(limit = 30): string[] {
    const rows = this.db
      .prepare(`
        SELECT digest_date
        FROM digests
        GROUP BY digest_date
        ORDER BY digest_date DESC
        LIMIT ?
      `)
      .all(limit) as Array<{ digest_date: string }>;

    return rows.map((row) => row.digest_date);
  }

  listSources(): SourceConfig[] {
    const rows = this.db
      .prepare(`
        SELECT id, name, feed_url, category, weight, extract_mode, enabled
        FROM sources
        WHERE enabled = 1
        ORDER BY weight DESC, name ASC
      `)
      .all() as Array<{
        id: string;
        name: string;
        feed_url: string;
        category: SourceConfig["category"];
        weight: number;
        extract_mode: SourceConfig["extractMode"];
        enabled: number;
      }>;

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      feedUrl: row.feed_url,
      category: row.category,
      weight: row.weight,
      extractMode: row.extract_mode,
      enabled: row.enabled === 1
    }));
  }

  listRecentRawItems(limit = 100): ArticleListItem[] {
    const rows = this.db
      .prepare(`
        SELECT
          raw_items.id,
          raw_items.source_id,
          raw_items.guid,
          raw_items.canonical_url,
          raw_items.source_url,
          raw_items.title,
          raw_items.published_at,
          raw_items.content_text,
          raw_items.source_name,
          raw_items.source_category,
          raw_items.created_at,
          article_summaries.title AS summary_title,
          article_summaries.short_summary AS summary_short_summary,
          article_summaries.long_summary AS summary_long_summary,
          article_summaries.why_it_matters AS summary_why_it_matters,
          article_summaries.tags_json AS summary_tags_json,
          article_summaries.created_at AS summary_created_at,
          article_summaries.updated_at AS summary_updated_at
        FROM raw_items
        LEFT JOIN article_summaries ON article_summaries.raw_item_id = raw_items.id
        ORDER BY published_at DESC
        LIMIT ?
      `)
      .all(limit) as Array<{
        id: number;
        source_id: string;
        guid: string;
        canonical_url: string;
        source_url: string;
        title: string;
        published_at: string;
        content_text: string;
        source_name: string;
        source_category: StoredRawItem["sourceCategory"];
        created_at: string;
        summary_title: string | null;
        summary_short_summary: string | null;
        summary_long_summary: string | null;
        summary_why_it_matters: string | null;
        summary_tags_json: string | null;
        summary_created_at: string | null;
        summary_updated_at: string | null;
      }>;

    return rows.map((row) => this.mapArticleRow(row));
  }

  getArticleListItemById(id: number): ArticleListItem | null {
    const row = this.db
      .prepare(`
        SELECT
          raw_items.id,
          raw_items.source_id,
          raw_items.guid,
          raw_items.canonical_url,
          raw_items.source_url,
          raw_items.title,
          raw_items.published_at,
          raw_items.content_text,
          raw_items.source_name,
          raw_items.source_category,
          raw_items.created_at,
          article_summaries.title AS summary_title,
          article_summaries.short_summary AS summary_short_summary,
          article_summaries.long_summary AS summary_long_summary,
          article_summaries.why_it_matters AS summary_why_it_matters,
          article_summaries.tags_json AS summary_tags_json,
          article_summaries.created_at AS summary_created_at,
          article_summaries.updated_at AS summary_updated_at
        FROM raw_items
        LEFT JOIN article_summaries ON article_summaries.raw_item_id = raw_items.id
        WHERE raw_items.id = ?
      `)
      .get(id) as
      | {
          id: number;
          source_id: string;
          guid: string;
          canonical_url: string;
          source_url: string;
          title: string;
          published_at: string;
          content_text: string;
          source_name: string;
          source_category: StoredRawItem["sourceCategory"];
          created_at: string;
          summary_title: string | null;
          summary_short_summary: string | null;
          summary_long_summary: string | null;
          summary_why_it_matters: string | null;
          summary_tags_json: string | null;
          summary_created_at: string | null;
          summary_updated_at: string | null;
        }
      | undefined;

    return row ? this.mapArticleRow(row) : null;
  }

  getRawItemById(id: number): StoredRawItem | null {
    const row = this.db
      .prepare(`
        SELECT id, source_id, guid, canonical_url, source_url, title, published_at, content_text, source_name, source_category, created_at
        FROM raw_items
        WHERE id = ?
      `)
      .get(id) as
      | {
          id: number;
          source_id: string;
          guid: string;
          canonical_url: string;
          source_url: string;
          title: string;
          published_at: string;
          content_text: string;
          source_name: string;
          source_category: StoredRawItem["sourceCategory"];
          created_at: string;
        }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      sourceId: row.source_id,
      guid: row.guid,
      canonicalUrl: row.canonical_url,
      sourceUrl: row.source_url,
      title: row.title,
      publishedAt: row.published_at,
      contentText: row.content_text,
      sourceName: row.source_name,
      sourceCategory: row.source_category,
      createdAt: row.created_at
    };
  }

  saveArticleSummary(rawItemId: number, summary: ArticleSummaryRecord | Omit<ArticleSummaryRecord, "rawItemId" | "createdAt" | "updatedAt">): void {
    const existing = this.db
      .prepare("SELECT created_at FROM article_summaries WHERE raw_item_id = ?")
      .get(rawItemId) as { created_at: string } | undefined;
    const now = new Date().toISOString();
    const createdAt = existing?.created_at ?? now;

    this.db
      .prepare(`
        INSERT INTO article_summaries (
          raw_item_id, title, short_summary, long_summary, why_it_matters, tags_json, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(raw_item_id) DO UPDATE SET
          title = excluded.title,
          short_summary = excluded.short_summary,
          long_summary = excluded.long_summary,
          why_it_matters = excluded.why_it_matters,
          tags_json = excluded.tags_json,
          updated_at = excluded.updated_at
      `)
      .run(
        rawItemId,
        summary.title,
        summary.shortSummary,
        summary.longSummary,
        summary.whyItMatters,
        JSON.stringify(summary.tags),
        createdAt,
        now
      );
  }

  getLastJobRun(): JobRunRecord | null {
    const row = this.db
      .prepare(`
        SELECT id, started_at, finished_at, status, summary, error_text, created_count
        FROM job_runs
        ORDER BY id DESC
        LIMIT 1
      `)
      .get() as
      | {
          id: number;
          started_at: string;
          finished_at: string | null;
          status: string;
          summary: string | null;
          error_text: string | null;
          created_count: number;
        }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      status: row.status,
      summary: row.summary,
      errorText: row.error_text,
      createdCount: row.created_count
    };
  }

  private mapDigest(row: DigestRow): DigestRecord {
    const entries = this.db
      .prepare(`
        SELECT rank, title, short_summary, long_summary, why_it_matters, tags_json, canonical_url, source_links_json
        FROM digest_entries
        WHERE digest_id = ?
        ORDER BY rank ASC
      `)
      .all(row.id) as Array<{
        rank: number;
        title: string;
        short_summary: string;
        long_summary: string;
        why_it_matters: string;
        tags_json: string;
        canonical_url: string;
        source_links_json: string;
      }>;

    return {
      id: row.id,
      digestDate: row.digest_date,
      revision: row.revision,
      contentHash: row.content_hash,
      createdAt: row.created_at,
      entries: entries.map((entry) => ({
        rank: entry.rank,
        title: entry.title,
        shortSummary: entry.short_summary,
        longSummary: entry.long_summary,
        whyItMatters: entry.why_it_matters,
        tags: JSON.parse(entry.tags_json) as string[],
        canonicalUrl: entry.canonical_url,
        sourceLinks: JSON.parse(entry.source_links_json) as DigestEntryRecord["sourceLinks"]
      }))
    };
  }
}
