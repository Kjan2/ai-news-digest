export type SourceCategory = "industry" | "research";
export type ExtractMode = "feed-only" | "feed-first";
export type ArticleLayout = "tiles" | "rows";
export type ArticleSummaryFilter = "all" | "digested" | "raw";
export type ArticleInclusionFilter = "all" | "latest_digest" | "not_in_latest_digest";
export type JobType = "fetch" | "digest";
export type JobRunSourceStatus = "success" | "empty" | "error";

export interface SourceConfig {
  id: string;
  name: string;
  feedUrl: string;
  category: SourceCategory;
  weight: number;
  extractMode: ExtractMode;
  digestGroup?: string;
  digestGroupMaxEntries?: number;
  enabled: boolean;
}

export interface RawItem {
  sourceId: string;
  sourceName: string;
  sourceCategory: SourceCategory;
  guid: string;
  canonicalUrl: string;
  sourceUrl: string;
  title: string;
  publishedAt: string;
  contentText: string;
}

export interface StoredRawItem extends RawItem {
  id: number;
  createdAt: string;
}

export interface ArticleSummaryRecord extends SummarizedCluster {
  rawItemId: number;
  createdAt: string;
  updatedAt: string;
}

export interface ArticleListItem extends StoredRawItem {
  summary: ArticleSummaryRecord | null;
  includedInLatestDigest: boolean;
  latestDigestDate: string | null;
}

export interface ArticleQuery {
  q: string;
  source: string | null;
  excludeArxiv: boolean;
  excludedSources: string[];
  category: SourceCategory | "all";
  summary: ArticleSummaryFilter;
  included: ArticleInclusionFilter;
  layout: ArticleLayout;
  path: string;
  limit: number;
}

export interface ArticleListResult {
  items: ArticleListItem[];
  totalCount: number;
  visibleCount: number;
}

export interface ClusterSourceLink {
  sourceId: string;
  sourceName: string;
  url: string;
}

export interface StoryCluster {
  key: string;
  title: string;
  canonicalUrl: string;
  category: SourceCategory;
  score: number;
  publishedAt: string;
  items: RawItem[];
  sourceLinks: ClusterSourceLink[];
}

export interface SummarizedCluster {
  title: string;
  shortSummary: string;
  longSummary: string;
  whyItMatters: string;
  tags: string[];
}

export interface DigestEntryRecord extends SummarizedCluster {
  rank: number;
  canonicalUrl: string;
  sourceLinks: ClusterSourceLink[];
}

export interface DigestRecord {
  id: number;
  digestDate: string;
  revision: number;
  contentHash: string;
  createdAt: string;
  entries: DigestEntryRecord[];
}

export interface JobRunRecord {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  status: string;
  summary: string | null;
  errorText: string | null;
  createdCount: number;
  jobType: JobType | null;
}

export interface JobRunSourceResultRecord {
  jobRunId: number;
  sourceId: string;
  status: JobRunSourceStatus;
  itemCount: number;
  errorText: string | null;
}

export interface SourceFetchResult {
  sourceId: string;
  status: JobRunSourceStatus;
  itemCount: number;
  errorText: string | null;
}

export interface FeedFetchResult {
  items: RawItem[];
  sourceResults: SourceFetchResult[];
}

export interface SiteStatusSnapshot {
  lastJobRun: JobRunRecord | null;
  lastSuccessfulFetchAt: string | null;
  lastSuccessfulDigestAt: string | null;
  latestFetchWarning: string | null;
}

export interface RuntimeEnv {
  port: number;
  appBaseUrl: string;
  digestTimezone: string;
  dbPath: string;
  dataDir: string;
  backupDir: string;
  lockPath: string;
  digestSize: number;
  llmBaseUrl: string | null;
  llmApiKey: string | null;
  llmModel: string | null;
  telegramBotToken: string | null;
  telegramChatId: string | null;
}

export interface PipelineResult {
  status: "success" | "unchanged" | "no_items";
  digestDate: string;
  digestRevision: number | null;
  entryCount: number;
  message: string;
  sentTelegram: boolean;
}

export interface RawRefreshResult {
  count: number;
  message: string;
}
