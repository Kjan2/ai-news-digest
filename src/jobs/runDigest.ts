import { createRuntime, type RuntimeContext } from "../lib/runtime.js";
import { clusterStories, selectTopDigestClusters } from "../lib/cluster/clusterStories.js";
import { fetchFeedItems } from "../lib/feeds/fetchFeeds.js";
import { summarizeClusterWithDiagnostics } from "../lib/summarizer/openaiCompatible.js";
import { logDigestDiagnosticsSummary, logFallbackSummaryDiagnostics } from "../lib/summarizer/diagnostics.js";
import { providerConfigFromEnv } from "../lib/providerSettings.js";
import { sendTelegramDigest } from "../lib/telegram/sendDigest.js";
import type {
  DigestKind,
  DigestEntryRecord,
  DigestPreviewRecord,
  FeedFetchResult,
  PipelineResult,
  SummaryDiagnostics,
  ProviderConfig,
  RawItem,
  RawRefreshResult
} from "../lib/types.js";
import { withJobLock } from "../lib/utils/lock.js";
import { getDailyDigestPeriod, getPreviousIsoWeekPeriod, zonedDateStartToUtcIso } from "../lib/utils/time.js";
import { hashContent } from "../lib/utils/text.js";

const DIGEST_SUMMARY_CONCURRENCY = 2;

function dedupeItems(items: RawItem[]): RawItem[] {
  const byUrl = new Map<string, RawItem>();
  for (const item of items) {
    const existing = byUrl.get(item.canonicalUrl);
    if (!existing || existing.contentText.length < item.contentText.length) {
      byUrl.set(item.canonicalUrl, item);
    }
  }
  return [...byUrl.values()];
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(concurrency, 1), items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await mapper(items[index]!, index);
      }
    })
  );

  return results;
}

async function backupDatabase(runtime: RuntimeContext, digestDate: string): Promise<void> {
  const target = `${runtime.env.backupDir}/digest-${digestDate}.sqlite`;
  await runtime.db.backup(target).catch(() => undefined);
}

function getDigestPeriod(kind: DigestKind, runtime: RuntimeContext): { digestDate: string; periodStart: string; periodEnd: string } {
  const now = new Date();
  return kind === "weekly"
    ? getPreviousIsoWeekPeriod(now, runtime.env.digestTimezone)
    : getDailyDigestPeriod(now, runtime.env.digestTimezone);
}

async function collectFreshRawItems(runtime: RuntimeContext): Promise<FeedFetchResult> {
  const fetched = await fetchFeedItems(runtime.sources);
  return {
    items: dedupeItems(fetched.items),
    sourceResults: fetched.sourceResults
  };
}

interface BuiltDigest {
  entries: DigestEntryRecord[];
  diagnostics: SummaryDiagnostics[];
}

async function buildDigestEntries(runtime: RuntimeContext, items: RawItem[], provider: ProviderConfig | null, kind: DigestKind): Promise<BuiltDigest> {
  const clusters = selectTopDigestClusters(
    clusterStories(items, runtime.sources),
    runtime.sources,
    kind === "weekly" ? runtime.env.weeklyDigestSize : runtime.env.digestSize
  );

  return summarizeDigestClusters(clusters, provider);
}

async function summarizeDigestClusters(clusters: ReturnType<typeof selectTopDigestClusters>, provider: ProviderConfig | null): Promise<BuiltDigest> {
  const results = await mapWithConcurrency(
    clusters,
    DIGEST_SUMMARY_CONCURRENCY,
    async (cluster, index) => {
      const summary = await summarizeClusterWithDiagnostics(cluster, provider);
      logFallbackSummaryDiagnostics({
        scope: "digest",
        rank: index + 1,
        title: cluster.title,
        url: cluster.canonicalUrl,
        diagnostics: summary.diagnostics
      });
      return {
        rank: index + 1,
        title: summary.title,
        shortSummary: summary.shortSummary,
        longSummary: summary.longSummary,
        whyItMatters: summary.whyItMatters,
        tags: summary.tags,
        canonicalUrl: cluster.canonicalUrl,
        sourceLinks: cluster.sourceLinks,
        diagnostics: summary.diagnostics
      };
    }
  );

  logDigestDiagnosticsSummary(results.map((result) => result.diagnostics));

  return {
    entries: results.map(({ diagnostics: _diagnostics, ...entry }) => entry satisfies DigestEntryRecord),
    diagnostics: results.map((result) => result.diagnostics)
  };
}

function summarizeDiagnostics(diagnostics: SummaryDiagnostics[]): {
  fallbackCount: number;
  fallbackReasons: string[];
} {
  const fallbackReasons = [...new Set(
    diagnostics
      .filter((diagnostic) => diagnostic.source === "fallback")
      .map((diagnostic) => diagnostic.fallbackReason)
      .filter((reason): reason is string => Boolean(reason))
  )];

  return {
    fallbackCount: diagnostics.filter((diagnostic) => diagnostic.source === "fallback").length,
    fallbackReasons
  };
}

function buildDigestMessage(revision: number, entryCount: number, fallbackCount: number, fallbackReasons: string[]): string {
  const base = `Created digest revision ${revision} with ${entryCount} entries.`;
  if (fallbackCount === 0) {
    return base;
  }
  const reasonText = fallbackReasons.length > 0 ? ` Reasons: ${fallbackReasons.join(", ")}.` : "";
  return `${base} ${fallbackCount} entries used fallback summaries.${reasonText}`;
}

function digestStatusFromFallbacks(fallbackCount: number): PipelineResult["status"] {
  return fallbackCount > 0 ? "degraded" : "success";
}

export async function refreshRawItems(runtime: RuntimeContext): Promise<RawRefreshResult> {
  return withJobLock(runtime.env.lockPath, async () => {
    runtime.repo.markRunningJobsAsInterrupted();
    const jobRunId = runtime.repo.createJobRun(new Date().toISOString(), "fetch");

    try {
      const { items: uniqueItems, sourceResults } = await collectFreshRawItems(runtime);
      runtime.repo.saveJobRunSourceResults(jobRunId, sourceResults);
      if (uniqueItems.length === 0) {
        const message = "No raw articles were fetched from the current source list.";
        runtime.repo.finishJobRun(jobRunId, "no_items", message, 0);
        return { count: 0, message };
      }

      runtime.repo.recordRawItems(uniqueItems);
      const message = `Fetched ${uniqueItems.length} raw articles from ${runtime.sources.length} sources.`;
      runtime.repo.finishJobRun(jobRunId, "fetched", message, uniqueItems.length);
      return {
        count: uniqueItems.length,
        message
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown raw article fetch failure";
      runtime.repo.finishJobRun(jobRunId, "error", "Raw article fetch failed.", 0, message);
      throw error;
    }
  });
}

export async function previewDigest(runtime: RuntimeContext, provider: ProviderConfig | null, providerSource: "user" | "global", kind: DigestKind = "daily"): Promise<DigestPreviewRecord> {
  return withJobLock(runtime.env.lockPath, async () => {
    const period = getDigestPeriod(kind, runtime);
    const { items: uniqueItems } = await collectFreshRawItems(runtime);
    runtime.repo.recordRawItems(uniqueItems);
    const items = kind === "weekly"
      ? runtime.repo.listRawItemsPublishedBetween(
          zonedDateStartToUtcIso(period.periodStart, runtime.env.digestTimezone),
          zonedDateStartToUtcIso(nextDay(period.periodEnd), runtime.env.digestTimezone)
        )
      : uniqueItems;
    const builtDigest = await buildDigestEntries(runtime, items, provider, kind);

    return {
      previewOnly: true,
      digestKind: kind,
      digestDate: period.digestDate,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
      generatedAt: new Date().toISOString(),
      entryCount: builtDigest.entries.length,
      entries: builtDigest.entries,
      providerSource
    };
  });
}

function nextDay(dateText: string): string {
  const [year, month, day] = dateText.split("-").map(Number);
  return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (day ?? 1) + 1)).toISOString().slice(0, 10);
}

export async function runDigestPipeline(runtime: RuntimeContext, options: { kind?: DigestKind } = {}): Promise<PipelineResult> {
  return withJobLock(runtime.env.lockPath, async () => {
    const kind = options.kind ?? "daily";
    const period = getDigestPeriod(kind, runtime);
    const provider = providerConfigFromEnv(runtime.env);
    runtime.repo.markRunningJobsAsInterrupted();
    const jobRunId = runtime.repo.createJobRun(new Date().toISOString(), "digest");

    try {
      const { items: uniqueItems, sourceResults } = await collectFreshRawItems(runtime);
      runtime.repo.saveJobRunSourceResults(jobRunId, sourceResults);

      if (uniqueItems.length === 0) {
        const message = "No feed items were fetched from the curated source set.";
        runtime.repo.finishJobRun(jobRunId, "no_items", message, 0);
        return {
          status: "no_items",
          digestKind: kind,
          digestDate: period.digestDate,
          periodStart: period.periodStart,
          periodEnd: period.periodEnd,
          digestRevision: null,
          entryCount: 0,
          fallbackCount: 0,
          fallbackReasons: [],
          message,
          sentTelegram: false
        };
      }

      const rawItemIdsByUrl = runtime.repo.recordRawItems(uniqueItems);
      const digestItems = kind === "weekly"
        ? runtime.repo.listRawItemsPublishedBetween(
            zonedDateStartToUtcIso(period.periodStart, runtime.env.digestTimezone),
            zonedDateStartToUtcIso(nextDay(period.periodEnd), runtime.env.digestTimezone)
          )
        : uniqueItems;
      if (digestItems.length === 0) {
        const message = kind === "weekly"
          ? `No stored feed items were published during ${period.periodStart} through ${period.periodEnd}.`
          : "No feed items were fetched from the curated source set.";
        runtime.repo.finishJobRun(jobRunId, "no_items", message, 0);
        return {
          status: "no_items",
          digestKind: kind,
          digestDate: period.digestDate,
          periodStart: period.periodStart,
          periodEnd: period.periodEnd,
          digestRevision: null,
          entryCount: 0,
          fallbackCount: 0,
          fallbackReasons: [],
          message,
          sentTelegram: false
        };
      }
      const clusters = selectTopDigestClusters(
        clusterStories(digestItems, runtime.sources),
        runtime.sources,
        kind === "weekly" ? runtime.env.weeklyDigestSize : runtime.env.digestSize
      );
      const allRawItemIdsByUrl = kind === "weekly" ? runtime.repo.recordRawItems(digestItems) : rawItemIdsByUrl;
      runtime.repo.replaceClusters(kind, period.digestDate, clusters, allRawItemIdsByUrl);
      const builtDigest = await summarizeDigestClusters(clusters, provider);
      const entries = builtDigest.entries;
      const { fallbackCount, fallbackReasons } = summarizeDiagnostics(builtDigest.diagnostics);

      const contentHash = hashContent(JSON.stringify(entries));
      const saved = runtime.repo.saveDigest(kind, period.digestDate, period.periodStart, period.periodEnd, entries, contentHash);
      const digest = runtime.repo.getDigestByDate(period.digestDate, kind);
      if (!digest) {
        throw new Error("Digest could not be reloaded after save.");
      }

      let sentTelegram = false;
      let status: PipelineResult["status"] = digestStatusFromFallbacks(fallbackCount);
      let message = buildDigestMessage(saved.revision, entries.length, fallbackCount, fallbackReasons);

      if (saved.changed) {
        await backupDatabase(runtime, `${kind}-${period.digestDate}`);
        sentTelegram = await sendTelegramDigest(runtime.env, digest);
      } else {
        status = "unchanged";
        message = `Digest content did not change for ${period.digestDate}.`;
      }

      runtime.repo.finishJobRun(jobRunId, status, message, entries.length);
      return {
        status,
        digestKind: kind,
        digestDate: period.digestDate,
        periodStart: period.periodStart,
        periodEnd: period.periodEnd,
        digestRevision: saved.revision,
        entryCount: entries.length,
        fallbackCount,
        fallbackReasons,
        message,
        sentTelegram
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown digest failure";
      runtime.repo.finishJobRun(jobRunId, "error", "Digest run failed.", 0, message);
      throw error;
    }
  });
}

async function main(): Promise<void> {
  const runtime = createRuntime();
  try {
    const result = await runDigestPipeline(runtime, {
      kind: process.argv.includes("--weekly") ? "weekly" : "daily"
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    runtime.db.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
