export type SourceCategory = "industry" | "research";
export type ExtractMode = "feed-only" | "feed-first";
export type ArticleLayout = "tiles" | "rows";
export type ArticleSummaryFilter = "all" | "digested" | "raw";
export type ArticleInclusionFilter = "all" | "latest_digest" | "not_in_latest_digest";
export type JobType = "fetch" | "digest";
export type JobRunSourceStatus = "success" | "empty" | "error";
export type DigestKind = "daily" | "weekly";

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

export interface PreviewArticleSummary extends SummarizedCluster {
  previewOnly: true;
  providerSource: "user" | "global";
}

export type ArticleSummaryView = ArticleSummaryRecord | PreviewArticleSummary;

export interface ArticleListItem extends StoredRawItem {
  summary: ArticleSummaryView | null;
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

export type SummarySource = "model" | "fallback";

export interface SummaryAttemptDiagnostics {
  stage: "initial" | "repair" | "rewrite";
  parseStatus?: "valid" | "invalid_json" | "invalid_shape";
  recoveryKind?: "local_shape_coercion" | "local_label_parse" | "remote_repair";
  qualityIssues?: string[];
  providerFailureKind?: "http_error" | "request_error" | "timeout" | "invalid_response_shape" | "empty_content" | "provider_error_payload";
  httpStatus?: number;
  providerErrorCode?: string;
  modelCapability?: "json_mode" | "best_effort_json" | "unsupported" | "unknown";
  modelCapabilityReason?: string;
  responseFormatKind?: "json_schema" | "json_object" | "none";
  retriedWithoutResponseFormat?: boolean;
  responseFormatRetryHttpStatus?: number;
  responseFormatRetryErrorCode?: string;
  rateLimitRetryCount?: number;
}

export interface SummaryDiagnostics {
  source: SummarySource;
  fallbackReason: string | null;
  attempts?: SummaryAttemptDiagnostics[];
}

export interface SummarizedClusterResult extends SummarizedCluster {
  diagnostics: SummaryDiagnostics;
}

export interface ProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface UserProviderSettingsRecord {
  userId: string;
  displayBaseUrl: string;
  displayModel: string;
  apiKeyLast4: string;
  validationStatus: "valid";
  validationCheckedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredUserProviderSettingsRecord extends UserProviderSettingsRecord {
  encryptedPayload: string;
}

export interface EffectiveProviderConfig {
  currentUserId: string | null;
  providerConfig: ProviderConfig | null;
  source: "user" | "global";
  previewOnly: boolean;
  userSettings: UserProviderSettingsRecord | null;
}

export interface DigestEntryRecord extends SummarizedCluster {
  rank: number;
  canonicalUrl: string;
  sourceLinks: ClusterSourceLink[];
}

export interface DigestRecord {
  id: number;
  digestKind: DigestKind;
  digestDate: string;
  periodStart: string;
  periodEnd: string;
  revision: number;
  contentHash: string;
  createdAt: string;
  entries: DigestEntryRecord[];
}

export interface DigestPreviewRecord {
  previewOnly: true;
  digestKind: DigestKind;
  digestDate: string;
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  entryCount: number;
  entries: DigestEntryRecord[];
  providerSource: "user" | "global";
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
  weeklyDigestSize: number;
  llmBaseUrl: string | null;
  llmApiKey: string | null;
  llmModel: string | null;
  userProviderSettingsSecret: string | null;
  telegramBotToken: string | null;
  telegramChatId: string | null;
}

export interface PipelineResult {
  status: "success" | "degraded" | "unchanged" | "no_items";
  digestKind: DigestKind;
  digestDate: string;
  periodStart: string;
  periodEnd: string;
  digestRevision: number | null;
  entryCount: number;
  fallbackCount: number;
  fallbackReasons: string[];
  message: string;
  sentTelegram: boolean;
}

export interface RawRefreshResult {
  count: number;
  message: string;
}
