import type Database from "better-sqlite3";
import type {
  ArticleListItem,
  ArticleListResult,
  ArticleQuery,
  ArticleSummaryRecord,
  DigestEntryRecord,
  DigestKind,
  DigestRecord,
  JobRunRecord,
  JobRunSourceResultRecord,
  JobType,
  RawItem,
  SiteStatusSnapshot,
  StoredUserProviderSettingsRecord,
  SourceConfig,
  SourceFetchResult,
  StoredRawItem,
  StoryCluster
} from "../types.js";

interface DigestRow {
  id: number;
  digest_kind: DigestKind;
  digest_date: string;
  period_start: string;
  period_end: string;
  revision: number;
  content_hash: string;
  created_at: string;
}

interface ArticleRow {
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
  latest_digest_date: string | null;
  summary_title: string | null;
  summary_short_summary: string | null;
  summary_long_summary: string | null;
  summary_why_it_matters: string | null;
  summary_tags_json: string | null;
  summary_created_at: string | null;
  summary_updated_at: string | null;
}

interface JobRunRow {
  id: number;
  started_at: string;
  finished_at: string | null;
  status: string;
  summary: string | null;
  error_text: string | null;
  created_count: number;
  job_type: JobType | null;
}

interface CountRow {
  count: number;
}

interface UserProviderSettingsRow {
  user_id: string;
  encrypted_payload: string;
  display_base_url: string;
  display_model: string;
  api_key_last4: string;
  validation_status: "valid";
  validation_checked_at: string;
  created_at: string;
  updated_at: string;
}

const ARTICLE_ROWS_CTE = `
  WITH latest_digest AS (
    SELECT digest_date
    FROM digests
    WHERE digest_kind = 'daily'
    ORDER BY digest_date DESC, revision DESC
    LIMIT 1
  ),
  latest_digest_items AS (
    SELECT DISTINCT
      cluster_items.raw_item_id AS raw_item_id,
      latest_digest.digest_date AS digest_date
    FROM latest_digest
    JOIN clusters ON clusters.digest_kind = 'daily' AND clusters.digest_date = latest_digest.digest_date
    JOIN cluster_items ON cluster_items.cluster_id = clusters.id
  ),
  article_rows AS (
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
      latest_digest_items.digest_date AS latest_digest_date,
      article_summaries.title AS summary_title,
      article_summaries.short_summary AS summary_short_summary,
      article_summaries.long_summary AS summary_long_summary,
      article_summaries.why_it_matters AS summary_why_it_matters,
      article_summaries.tags_json AS summary_tags_json,
      article_summaries.created_at AS summary_created_at,
      article_summaries.updated_at AS summary_updated_at
    FROM raw_items
    LEFT JOIN article_summaries ON article_summaries.raw_item_id = raw_items.id
    LEFT JOIN latest_digest_items ON latest_digest_items.raw_item_id = raw_items.id
  )
`;

const DEFAULT_EXCLUDED_SOURCE_IDS = ["arxiv-cs-ai", "arxiv-cs-lg"] as const;

function defaultArticleQuery(overrides: Partial<ArticleQuery> = {}): ArticleQuery {
  return {
    q: "",
    source: null,
    excludeArxiv: true,
    excludedSources: [],
    category: "all",
    summary: "all",
    included: "all",
    layout: "tiles",
    path: "/articles",
    limit: 0,
    ...overrides
  };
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

  private mapArticleRow(row: ArticleRow): ArticleListItem {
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
      includedInLatestDigest: row.latest_digest_date !== null,
      latestDigestDate: row.latest_digest_date,
      summary:
        row.summary_title &&
        row.summary_short_summary &&
        row.summary_long_summary &&
        row.summary_why_it_matters &&
        row.summary_tags_json &&
        row.summary_created_at &&
        row.summary_updated_at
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

  private mapJobRunRow(row: JobRunRow): JobRunRecord {
    return {
      id: row.id,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      status: row.status,
      summary: row.summary,
      errorText: row.error_text,
      createdCount: row.created_count,
      jobType: row.job_type
    };
  }

  private mapUserProviderSettingsRow(row: UserProviderSettingsRow): StoredUserProviderSettingsRecord {
    return {
      userId: row.user_id,
      encryptedPayload: row.encrypted_payload,
      displayBaseUrl: row.display_base_url,
      displayModel: row.display_model,
      apiKeyLast4: row.api_key_last4,
      validationStatus: row.validation_status,
      validationCheckedAt: row.validation_checked_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  private buildArticleFilter(query: ArticleQuery): {
    params: Record<string, string | number>;
    whereSql: string;
  } {
    const params: Record<string, string | number> = {};
    const clauses: string[] = [];
    const excludedSourceIds = [
      ...(query.excludeArxiv ? DEFAULT_EXCLUDED_SOURCE_IDS : []),
      ...query.excludedSources
    ].filter((sourceId, index, sourceIds) => sourceId !== query.source && sourceIds.indexOf(sourceId) === index);

    if (query.q.trim()) {
      params.search = `%${query.q.trim().toLowerCase()}%`;
      clauses.push(`
        (
          lower(title) LIKE @search OR
          lower(content_text) LIKE @search OR
          lower(COALESCE(summary_title, '')) LIKE @search OR
          lower(COALESCE(summary_short_summary, '')) LIKE @search OR
          lower(COALESCE(summary_long_summary, '')) LIKE @search OR
          lower(COALESCE(summary_why_it_matters, '')) LIKE @search
        )
      `);
    }

    if (query.source) {
      params.source = query.source;
      clauses.push("source_id = @source");
    }

    if (excludedSourceIds.length > 0) {
      const placeholders = excludedSourceIds.map((_, index) => `@excludedSource${index}`);
      for (const [index, sourceId] of excludedSourceIds.entries()) {
        params[`excludedSource${index}`] = sourceId;
      }
      clauses.push(`source_id NOT IN (${placeholders.join(", ")})`);
    }

    if (query.category !== "all") {
      params.category = query.category;
      clauses.push("source_category = @category");
    }

    if (query.summary === "digested") {
      clauses.push("summary_title IS NOT NULL");
    }

    if (query.summary === "raw") {
      clauses.push("summary_title IS NULL");
    }

    if (query.included === "latest_digest") {
      clauses.push("latest_digest_date IS NOT NULL");
    }

    if (query.included === "not_in_latest_digest") {
      clauses.push("latest_digest_date IS NULL");
    }

    return {
      params,
      whereSql: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : ""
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

  createJobRun(startedAt: string, jobType: JobType): number {
    const result = this.db
      .prepare("INSERT INTO job_runs (started_at, status, job_type) VALUES (?, ?, ?)")
      .run(startedAt, "running", jobType);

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

  saveJobRunSourceResults(jobRunId: number, sourceResults: SourceFetchResult[]): void {
    if (sourceResults.length === 0) {
      return;
    }

    const statement = this.db.prepare(`
      INSERT INTO job_run_source_results (
        job_run_id, source_id, status, item_count, error_text
      )
      VALUES (@jobRunId, @sourceId, @status, @itemCount, @errorText)
      ON CONFLICT(job_run_id, source_id) DO UPDATE SET
        status = excluded.status,
        item_count = excluded.item_count,
        error_text = excluded.error_text
    `);

    const transaction = this.db.transaction((rows: SourceFetchResult[]) => {
      for (const result of rows) {
        statement.run({
          jobRunId,
          sourceId: result.sourceId,
          status: result.status,
          itemCount: result.itemCount,
          errorText: result.errorText
        });
      }
    });

    transaction(sourceResults);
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

  listRawItemsPublishedBetween(startIso: string, endExclusiveIso: string): RawItem[] {
    const rows = this.db
      .prepare(`
        SELECT source_id, guid, canonical_url, source_url, title, published_at, content_text, source_name, source_category
        FROM raw_items
        WHERE published_at >= ?
          AND published_at < ?
        ORDER BY published_at DESC
      `)
      .all(startIso, endExclusiveIso) as Array<{
        source_id: string;
        guid: string;
        canonical_url: string;
        source_url: string;
        title: string;
        published_at: string;
        content_text: string;
        source_name: string;
        source_category: RawItem["sourceCategory"];
      }>;

    return rows.map((row) => ({
      sourceId: row.source_id,
      guid: row.guid,
      canonicalUrl: row.canonical_url,
      sourceUrl: row.source_url,
      title: row.title,
      publishedAt: row.published_at,
      contentText: row.content_text,
      sourceName: row.source_name,
      sourceCategory: row.source_category
    }));
  }

  replaceClusters(digestKind: DigestKind, digestDate: string, clusters: StoryCluster[], rawItemIdsByUrl: Map<string, number>): void {
    const deleteClusterItems = this.db.prepare(`
      DELETE FROM cluster_items
      WHERE cluster_id IN (SELECT id FROM clusters WHERE digest_kind = ? AND digest_date = ?)
    `);
    const deleteClusters = this.db.prepare("DELETE FROM clusters WHERE digest_kind = ? AND digest_date = ?");
    const insertCluster = this.db.prepare(`
      INSERT INTO clusters (
        digest_kind, digest_date, cluster_key, title, canonical_url, category, score, published_at, source_links_json, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertClusterItem = this.db.prepare(`
      INSERT OR IGNORE INTO cluster_items (cluster_id, raw_item_id)
      VALUES (?, ?)
    `);

    const transaction = this.db.transaction(() => {
      deleteClusterItems.run(digestKind, digestDate);
      deleteClusters.run(digestKind, digestDate);

      for (const cluster of clusters) {
        const result = insertCluster.run(
          digestKind,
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

  saveDigest(
    digestKind: DigestKind,
    digestDate: string,
    periodStart: string,
    periodEnd: string,
    entries: DigestEntryRecord[],
    contentHash: string
  ): { changed: boolean; id: number; revision: number } {
    const latest = this.db
      .prepare(`
        SELECT id, revision, content_hash
        FROM digests
        WHERE digest_kind = ?
          AND digest_date = ?
        ORDER BY revision DESC
        LIMIT 1
      `)
      .get(digestKind, digestDate) as { id: number; revision: number; content_hash: string } | undefined;

    if (latest && latest.content_hash === contentHash) {
      return {
        changed: false,
        id: latest.id,
        revision: latest.revision
      };
    }

    const revision = latest ? latest.revision + 1 : 1;
    const insertDigest = this.db.prepare(`
      INSERT INTO digests (digest_kind, digest_date, period_start, period_end, revision, content_hash, item_count, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertEntry = this.db.prepare(`
      INSERT INTO digest_entries (
        digest_id, rank, title, short_summary, long_summary, why_it_matters, tags_json, canonical_url, source_links_json
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const transaction = this.db.transaction(() => {
      const digestResult = insertDigest.run(
        digestKind,
        digestDate,
        periodStart,
        periodEnd,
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

  getLatestDigest(digestKind: DigestKind = "daily"): DigestRecord | null {
    const row = this.db
      .prepare(`
        SELECT id, digest_kind, digest_date, period_start, period_end, revision, content_hash, created_at
        FROM digests
        WHERE digest_kind = ?
        ORDER BY digest_date DESC, revision DESC
        LIMIT 1
      `)
      .get(digestKind) as DigestRow | undefined;

    return row ? this.mapDigest(row) : null;
  }

  getDigestByDate(digestDate: string, digestKind: DigestKind = "daily"): DigestRecord | null {
    const row = this.db
      .prepare(`
        SELECT id, digest_kind, digest_date, period_start, period_end, revision, content_hash, created_at
        FROM digests
        WHERE digest_kind = ?
          AND digest_date = ?
        ORDER BY revision DESC
        LIMIT 1
      `)
      .get(digestKind, digestDate) as DigestRow | undefined;

    return row ? this.mapDigest(row) : null;
  }

  listArchiveDates(digestKind: DigestKind = "daily", limit = 30): string[] {
    const rows = this.db
      .prepare(`
        SELECT digest_date
        FROM digests
        WHERE digest_kind = ?
        GROUP BY digest_date
        ORDER BY digest_date DESC
        LIMIT ?
      `)
      .all(digestKind, limit) as Array<{ digest_date: string }>;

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

  listArticles(queryOverrides: Partial<ArticleQuery> = {}): ArticleListResult {
    const query = defaultArticleQuery(queryOverrides);
    const { params, whereSql } = this.buildArticleFilter(query);
    const limitSql = query.limit > 0 ? "LIMIT @limit" : "";
    const selectParams = query.limit > 0 ? { ...params, limit: query.limit } : params;

    const total = this.db
      .prepare(`
        ${ARTICLE_ROWS_CTE}
        SELECT COUNT(*) AS count
        FROM article_rows
      `)
      .get() as CountRow | undefined;
    const visible = this.db
      .prepare(`
        ${ARTICLE_ROWS_CTE}
        SELECT COUNT(*) AS count
        FROM article_rows
        ${whereSql}
      `)
      .get(params) as CountRow | undefined;
    const rows = this.db
      .prepare(`
        ${ARTICLE_ROWS_CTE}
        SELECT *
        FROM article_rows
        ${whereSql}
        ORDER BY published_at DESC
        ${limitSql}
      `)
      .all(selectParams) as ArticleRow[];

    return {
      items: rows.map((row) => this.mapArticleRow(row)),
      totalCount: total?.count ?? 0,
      visibleCount: visible?.count ?? 0
    };
  }

  listRecentRawItems(limit = 100): ArticleListItem[] {
    return this.listArticles({ limit }).items;
  }

  getArticleListItemById(id: number): ArticleListItem | null {
    const rows = this.db
      .prepare(`
        ${ARTICLE_ROWS_CTE}
        SELECT *
        FROM article_rows
        WHERE id = ?
        LIMIT 1
      `)
      .all(id) as ArticleRow[];

    return rows[0] ? this.mapArticleRow(rows[0]) : null;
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

  getStoredUserProviderSettings(userId: string): StoredUserProviderSettingsRecord | null {
    const row = this.db
      .prepare(`
        SELECT
          user_id,
          encrypted_payload,
          display_base_url,
          display_model,
          api_key_last4,
          validation_status,
          validation_checked_at,
          created_at,
          updated_at
        FROM user_provider_settings
        WHERE user_id = ?
        LIMIT 1
      `)
      .get(userId) as UserProviderSettingsRow | undefined;

    return row ? this.mapUserProviderSettingsRow(row) : null;
  }

  saveUserProviderSettings(input: {
    userId: string;
    encryptedPayload: string;
    displayBaseUrl: string;
    displayModel: string;
    apiKeyLast4: string;
    validationCheckedAt: string;
  }): void {
    const existing = this.db
      .prepare("SELECT created_at FROM user_provider_settings WHERE user_id = ?")
      .get(input.userId) as { created_at: string } | undefined;
    const now = new Date().toISOString();
    const createdAt = existing?.created_at ?? now;

    this.db
      .prepare(`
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
        VALUES (?, ?, ?, ?, ?, 'valid', ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          encrypted_payload = excluded.encrypted_payload,
          display_base_url = excluded.display_base_url,
          display_model = excluded.display_model,
          api_key_last4 = excluded.api_key_last4,
          validation_status = excluded.validation_status,
          validation_checked_at = excluded.validation_checked_at,
          updated_at = excluded.updated_at
      `)
      .run(
        input.userId,
        input.encryptedPayload,
        input.displayBaseUrl,
        input.displayModel,
        input.apiKeyLast4,
        input.validationCheckedAt,
        createdAt,
        now
      );
  }

  deleteUserProviderSettings(userId: string): void {
    this.db.prepare("DELETE FROM user_provider_settings WHERE user_id = ?").run(userId);
  }

  getLastJobRun(): JobRunRecord | null {
    const row = this.db
      .prepare(`
        SELECT id, started_at, finished_at, status, summary, error_text, created_count, job_type
        FROM job_runs
        ORDER BY id DESC
        LIMIT 1
      `)
      .get() as JobRunRow | undefined;

    return row ? this.mapJobRunRow(row) : null;
  }

  getSiteStatus(): SiteStatusSnapshot {
    const lastJobRun = this.getLastJobRun();
    const lastSuccessfulFetch = this.db
      .prepare(`
        SELECT finished_at
        FROM job_runs
        WHERE job_type = 'fetch'
          AND status = 'fetched'
          AND finished_at IS NOT NULL
        ORDER BY id DESC
        LIMIT 1
      `)
      .get() as { finished_at: string } | undefined;
    const lastSuccessfulDigest = this.db
      .prepare(`
        SELECT finished_at
        FROM job_runs
        WHERE job_type = 'digest'
          AND status IN ('success', 'unchanged')
          AND finished_at IS NOT NULL
        ORDER BY id DESC
        LIMIT 1
      `)
      .get() as { finished_at: string } | undefined;
    const latestFetch = this.db
      .prepare(`
        SELECT id, started_at, finished_at, status, summary, error_text, created_count, job_type
        FROM job_runs
        WHERE job_type = 'fetch'
        ORDER BY id DESC
        LIMIT 1
      `)
      .get() as JobRunRow | undefined;

    let latestFetchWarning: string | null = null;
    if (latestFetch) {
      const errorCountRow = this.db
        .prepare(`
          SELECT COUNT(*) AS count
          FROM job_run_source_results
          WHERE job_run_id = ?
            AND status = 'error'
        `)
        .get(latestFetch.id) as CountRow | undefined;
      const errorCount = errorCountRow?.count ?? 0;

      if (latestFetch.status === "error") {
        latestFetchWarning = "Latest fetch failed. Check the source list and server logs.";
      } else if (latestFetch.created_count === 0) {
        latestFetchWarning = "Latest fetch produced zero accepted articles.";
      } else if (errorCount > 0) {
        latestFetchWarning = `Latest fetch completed with ${errorCount} source failure${errorCount === 1 ? "" : "s"}.`;
      }
    }

    return {
      lastJobRun,
      lastSuccessfulFetchAt: lastSuccessfulFetch?.finished_at ?? null,
      lastSuccessfulDigestAt: lastSuccessfulDigest?.finished_at ?? null,
      latestFetchWarning
    };
  }

  listSourceResultsForJobRun(jobRunId: number): JobRunSourceResultRecord[] {
    const rows = this.db
      .prepare(`
        SELECT job_run_id, source_id, status, item_count, error_text
        FROM job_run_source_results
        WHERE job_run_id = ?
        ORDER BY source_id ASC
      `)
      .all(jobRunId) as Array<{
        job_run_id: number;
        source_id: string;
        status: JobRunSourceResultRecord["status"];
        item_count: number;
        error_text: string | null;
      }>;

    return rows.map((row) => ({
      jobRunId: row.job_run_id,
      sourceId: row.source_id,
      status: row.status,
      itemCount: row.item_count,
      errorText: row.error_text
    }));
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
      digestKind: row.digest_kind,
      digestDate: row.digest_date,
      periodStart: row.period_start,
      periodEnd: row.period_end,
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
