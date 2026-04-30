import { createRuntime, type RuntimeContext } from "../lib/runtime.js";
import { clusterStories, selectTopDigestClusters } from "../lib/cluster/clusterStories.js";
import { fetchFeedItems } from "../lib/feeds/fetchFeeds.js";
import { summarizeCluster } from "../lib/summarizer/openaiCompatible.js";
import { sendTelegramDigest } from "../lib/telegram/sendDigest.js";
import type { DigestEntryRecord, FeedFetchResult, PipelineResult, RawItem, RawRefreshResult } from "../lib/types.js";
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

export async function runDigestPipeline(runtime: RuntimeContext): Promise<PipelineResult> {
  return withJobLock(runtime.env.lockPath, async () => {
    const digestDate = formatDigestDate(new Date(), runtime.env.digestTimezone);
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

      const entries: DigestEntryRecord[] = [];
      for (const [index, cluster] of clusters.entries()) {
        const summary = await summarizeCluster(cluster, runtime.env);
        entries.push({
          rank: index + 1,
          title: summary.title,
          shortSummary: summary.shortSummary,
          longSummary: summary.longSummary,
          whyItMatters: summary.whyItMatters,
          tags: summary.tags,
          canonicalUrl: cluster.canonicalUrl,
          sourceLinks: cluster.sourceLinks
        });
      }

      const contentHash = hashContent(JSON.stringify(entries));
      const saved = runtime.repo.saveDigest(digestDate, entries, contentHash);
      const digest = runtime.repo.getDigestByDate(digestDate);
      if (!digest) {
        throw new Error("Digest could not be reloaded after save.");
      }

      let sentTelegram = false;
      let status: PipelineResult["status"] = "success";
      let message = `Created digest revision ${saved.revision} with ${entries.length} entries.`;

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
