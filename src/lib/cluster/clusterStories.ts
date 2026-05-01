import type { RawItem, SourceConfig, StoryCluster } from "../types.js";
import { cleanArticleText, hashContent, normalizeTitle, splitIntoSentences, tokenJaccardSimilarity } from "../utils/text.js";

const CLUSTER_SIMILARITY_THRESHOLD = 0.55;

function scoreCluster(clusterItems: RawItem[], sourceMap: Map<string, SourceConfig>): number {
  const uniqueSources = new Set(clusterItems.map((item) => item.sourceId));
  const weightScore = [...uniqueSources].reduce((sum, sourceId) => sum + (sourceMap.get(sourceId)?.weight ?? 1), 0);
  const latestPublishedAt = Math.max(...clusterItems.map((item) => new Date(item.publishedAt).getTime()));
  const ageHours = Math.max(0, (Date.now() - latestPublishedAt) / (1000 * 60 * 60));
  const recencyBoost = Math.max(0, 6 - ageHours / 6);
  const categoryBoost = clusterItems.some((item) => item.sourceCategory === "research") ? 1.5 : 0;
  const richestText = clusterItems
    .map((item) => cleanArticleText(item.contentText))
    .sort((left, right) => right.length - left.length)[0] ?? "";
  const sentenceCount = splitIntoSentences(richestText).length;
  const detailPenalty =
    richestText.length < 180 ? 4 :
      richestText.length < 360 || sentenceCount < 3 ? 2 :
        0;
  return weightScore + uniqueSources.size * 2 + recencyBoost + categoryBoost - detailPenalty;
}

function chooseClusterTitle(items: RawItem[]): string {
  return [...items].sort((left, right) => right.title.length - left.title.length)[0]?.title ?? "Untitled story";
}

function chooseCategory(items: RawItem[]): StoryCluster["category"] {
  return items.some((item) => item.sourceCategory === "research") ? "research" : "industry";
}

function getDigestGroupLimits(sourceConfigs: SourceConfig[]): Map<string, number> {
  const limits = new Map<string, number>();
  for (const source of sourceConfigs) {
    if (!source.digestGroup || !source.digestGroupMaxEntries) {
      continue;
    }
    const existing = limits.get(source.digestGroup);
    if (existing === undefined || source.digestGroupMaxEntries < existing) {
      limits.set(source.digestGroup, source.digestGroupMaxEntries);
    }
  }
  return limits;
}

function getClusterDigestGroups(
  cluster: StoryCluster,
  sourceMap: Map<string, SourceConfig>,
  digestGroupLimits: Map<string, number>
): string[] {
  return [...new Set(
    cluster.sourceLinks
      .map((link) => sourceMap.get(link.sourceId)?.digestGroup)
      .filter((group): group is string => Boolean(group && digestGroupLimits.has(group)))
  )];
}

export function selectTopDigestClusters(
  clusters: StoryCluster[],
  sourceConfigs: SourceConfig[],
  limit: number
): StoryCluster[] {
  const sourceMap = new Map(sourceConfigs.map((source) => [source.id, source]));
  const digestGroupLimits = getDigestGroupLimits(sourceConfigs);
  if (clusters.length <= limit && digestGroupLimits.size === 0) {
    return clusters;
  }
  if (digestGroupLimits.size === 0) {
    return clusters.slice(0, limit);
  }

  const selected: StoryCluster[] = [];
  const skipped: StoryCluster[] = [];
  const countsByGroup = new Map<string, number>();

  for (const cluster of clusters) {
    if (selected.length >= limit) {
      break;
    }

    const digestGroups = getClusterDigestGroups(cluster, sourceMap, digestGroupLimits);
    const exceedsGroupCap = digestGroups.some((group) => {
      const count = countsByGroup.get(group) ?? 0;
      const maxEntries = digestGroupLimits.get(group) ?? Number.POSITIVE_INFINITY;
      return count >= maxEntries;
    });

    if (exceedsGroupCap) {
      skipped.push(cluster);
      continue;
    }

    selected.push(cluster);
    for (const group of digestGroups) {
      countsByGroup.set(group, (countsByGroup.get(group) ?? 0) + 1);
    }
  }

  if (selected.length < limit) {
    for (const cluster of skipped) {
      if (selected.length >= limit) {
        break;
      }
      selected.push(cluster);
    }
  }

  return selected;
}

export function clusterStories(items: RawItem[], sourceConfigs: SourceConfig[]): StoryCluster[] {
  const sourceMap = new Map(sourceConfigs.map((source) => [source.id, source]));
  const sorted = [...items].sort(
    (left, right) => new Date(right.publishedAt).getTime() - new Date(left.publishedAt).getTime()
  );
  const groups: RawItem[][] = [];

  for (const item of sorted) {
    let matched = false;
    for (const group of groups) {
      const representative = group[0];
      const sameUrl = representative.canonicalUrl === item.canonicalUrl;
      const similarTitle =
        tokenJaccardSimilarity(representative.title, item.title) >= CLUSTER_SIMILARITY_THRESHOLD ||
        normalizeTitle(representative.title) === normalizeTitle(item.title);
      if (sameUrl || similarTitle) {
        group.push(item);
        matched = true;
        break;
      }
    }
    if (!matched) {
      groups.push([item]);
    }
  }

  return groups
    .map((group) => {
      const title = chooseClusterTitle(group);
      const canonicalUrl = group[0]?.canonicalUrl ?? "";
      const sourceLinks = [...new Map(group.map((item) => [item.sourceId, {
        sourceId: item.sourceId,
        sourceName: item.sourceName,
        url: item.sourceUrl
      }])).values()];

      return {
        key: hashContent(group.map((item) => item.canonicalUrl).sort().join("|")),
        title,
        canonicalUrl,
        category: chooseCategory(group),
        score: scoreCluster(group, sourceMap),
        publishedAt: group[0]?.publishedAt ?? new Date().toISOString(),
        items: group,
        sourceLinks
      } satisfies StoryCluster;
    })
    .sort((left, right) => right.score - left.score);
}
