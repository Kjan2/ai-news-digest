import { createRuntime, type RuntimeContext } from "../lib/runtime.js";
import { clusterStories, selectTopDigestClusters } from "../lib/cluster/clusterStories.js";
import { fetchFeedItems } from "../lib/feeds/fetchFeeds.js";
import { summarizeClusterWithDiagnostics } from "../lib/summarizer/openaiCompatible.js";
import { providerConfigFromEnv } from "../lib/providerSettings.js";
import { sendTelegramDigest } from "../lib/telegram/sendDigest.js";
import type {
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
import { formatDigestDate } from "../lib/utils/time.js";
import { hashContent } from "../lib/utils/text.js";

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

async function backupDatabase(runtime: RuntimeContext, digestDate: string): Promise<void> {
  const target = `${runtime.env.backupDir}/digest-${digestDate}.sqlite`;
  await runtime.db.backup(target).catch(() => undefined);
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

async function buildDigestEntries(runtime: RuntimeContext, items: RawItem[], provider: ProviderConfig | null): Promise<BuiltDigest> {
  const clusters = selectTopDigestClusters(
    clusterStories(items, runtime.sources),
    runtime.sources,
    runtime.env.digestSize
  );

  return summarizeDigestClusters(clusters, provider);
}

async function summarizeDigestClusters(clusters: ReturnType<typeof selectTopDigestClusters>, provider: ProviderConfig | null): Promise<BuiltDigest> {
  const results = await Promise.all(
    clusters.map(async (cluster, index) => {
      const summary = await summarizeClusterWithDiagnostics(cluster, provider);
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
    })
  );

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

export async function previewDigest(runtime: RuntimeContext, provider: ProviderConfig | null, providerSource: "user" | "global"): Promise<DigestPreviewRecord> {
  return withJobLock(runtime.env.lockPath, async () => {
    const digestDate = formatDigestDate(new Date(), runtime.env.digestTimezone);
    const { items: uniqueItems } = await collectFreshRawItems(runtime);
    const builtDigest = await buildDigestEntries(runtime, uniqueItems, provider);

    return {
      previewOnly: true,
      digestDate,
      generatedAt: new Date().toISOString(),
      entryCount: builtDigest.entries.length,
      entries: builtDigest.entries,
      providerSource
    };
  });
}

export async function runDigestPipeline(runtime: RuntimeContext): Promise<PipelineResult> {
  return withJobLock(runtime.env.lockPath, async () => {
    const digestDate = formatDigestDate(new Date(), runtime.env.digestTimezone);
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
          digestDate,
          digestRevision: null,
          entryCount: 0,
          fallbackCount: 0,
          fallbackReasons: [],
          message,
          sentTelegram: false
        };
      }

      const rawItemIdsByUrl = runtime.repo.recordRawItems(uniqueItems);
      const clusters = selectTopDigestClusters(
        clusterStories(uniqueItems, runtime.sources),
        runtime.sources,
        runtime.env.digestSize
      );
      runtime.repo.replaceClusters(digestDate, clusters, rawItemIdsByUrl);
      const builtDigest = await summarizeDigestClusters(clusters, provider);
      const entries = builtDigest.entries;
      const { fallbackCount, fallbackReasons } = summarizeDiagnostics(builtDigest.diagnostics);

      const contentHash = hashContent(JSON.stringify(entries));
      const saved = runtime.repo.saveDigest(digestDate, entries, contentHash);
      const digest = runtime.repo.getDigestByDate(digestDate);
      if (!digest) {
        throw new Error("Digest could not be reloaded after save.");
      }

      let sentTelegram = false;
      let status: PipelineResult["status"] = digestStatusFromFallbacks(fallbackCount);
      let message = buildDigestMessage(saved.revision, entries.length, fallbackCount, fallbackReasons);

      if (saved.changed) {
        await backupDatabase(runtime, digestDate);
        sentTelegram = await sendTelegramDigest(runtime.env, digest);
      } else {
        status = "unchanged";
        message = `Digest content did not change for ${digestDate}.`;
      }

      runtime.repo.finishJobRun(jobRunId, status, message, entries.length);
      return {
        status,
        digestDate,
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
    const result = await runDigestPipeline(runtime);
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
