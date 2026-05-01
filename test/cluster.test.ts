import test from "node:test";
import assert from "node:assert/strict";
import { clusterStories, selectTopDigestClusters } from "../src/lib/cluster/clusterStories.js";
import type { RawItem, SourceConfig, StoryCluster } from "../src/lib/types.js";

const sourceConfigs: SourceConfig[] = [
  {
    id: "arxiv-cs-ai",
    name: "arXiv cs.AI",
    feedUrl: "https://example.com/arxiv-cs-ai.xml",
    category: "research",
    weight: 4,
    extractMode: "feed-only",
    digestGroup: "arxiv",
    digestGroupMaxEntries: 2,
    enabled: true
  },
  {
    id: "arxiv-cs-lg",
    name: "arXiv cs.LG",
    feedUrl: "https://example.com/arxiv-cs-lg.xml",
    category: "research",
    weight: 4,
    extractMode: "feed-only",
    digestGroup: "arxiv",
    digestGroupMaxEntries: 2,
    enabled: true
  },
  {
    id: "openai-news",
    name: "OpenAI News",
    feedUrl: "https://example.com/openai.xml",
    category: "industry",
    weight: 5,
    extractMode: "feed-first",
    enabled: true
  },
  {
    id: "deepmind-news",
    name: "Google DeepMind",
    feedUrl: "https://example.com/deepmind.xml",
    category: "industry",
    weight: 5,
    extractMode: "feed-first",
    enabled: true
  }
];

function createCluster(sourceId: string, title: string, score: number): StoryCluster {
  return {
    key: `${sourceId}:${title}`,
    title,
    canonicalUrl: `https://example.com/${sourceId}/${encodeURIComponent(title)}`,
    category: sourceId.startsWith("arxiv-") ? "research" : "industry",
    score,
    publishedAt: "2026-04-29T04:00:00.000Z",
    items: [],
    sourceLinks: [
      {
        sourceId,
        sourceName: sourceConfigs.find((source) => source.id === sourceId)?.name ?? sourceId,
        url: `https://example.com/${sourceId}/${encodeURIComponent(title)}`
      }
    ]
  };
}

function createRawItem(title: string, contentText: string, publishedAt: string): RawItem {
  return {
    sourceId: "techcrunch-ai",
    sourceName: "TechCrunch AI",
    sourceCategory: "industry",
    guid: title,
    canonicalUrl: `https://example.com/${encodeURIComponent(title)}`,
    sourceUrl: `https://example.com/${encodeURIComponent(title)}`,
    title,
    publishedAt,
    contentText
  };
}

test("selectTopDigestClusters caps arxiv group entries before filling remaining slots", () => {
  const clusters = [
    createCluster("arxiv-cs-ai", "arxiv-1", 15),
    createCluster("arxiv-cs-lg", "arxiv-2", 14),
    createCluster("arxiv-cs-ai", "arxiv-3", 13),
    createCluster("arxiv-cs-lg", "arxiv-4", 12),
    createCluster("openai-news", "openai-1", 11),
    createCluster("deepmind-news", "deepmind-1", 10)
  ];

  const selected = selectTopDigestClusters(clusters, sourceConfigs, 4);

  assert.deepEqual(
    selected.map((cluster) => cluster.title),
    ["arxiv-1", "arxiv-2", "openai-1", "deepmind-1"]
  );
});

test("selectTopDigestClusters refills with capped groups when diversity is unavailable", () => {
  const clusters = [
    createCluster("arxiv-cs-ai", "arxiv-1", 15),
    createCluster("arxiv-cs-lg", "arxiv-2", 14),
    createCluster("arxiv-cs-ai", "arxiv-3", 13)
  ];

  const selected = selectTopDigestClusters(clusters, sourceConfigs, 3);

  assert.deepEqual(
    selected.map((cluster) => cluster.title),
    ["arxiv-1", "arxiv-2", "arxiv-3"]
  );
});

test("selectTopDigestClusters still enforces group caps when cluster count equals the digest size", () => {
  const clusters = [
    createCluster("arxiv-cs-ai", "arxiv-1", 15),
    createCluster("arxiv-cs-lg", "arxiv-2", 14),
    createCluster("arxiv-cs-ai", "arxiv-3", 13),
    createCluster("openai-news", "openai-1", 12)
  ];

  const selected = selectTopDigestClusters(clusters, sourceConfigs, 4);

  assert.deepEqual(
    selected.map((cluster) => cluster.title),
    ["arxiv-1", "arxiv-2", "openai-1", "arxiv-3"]
  );
});

test("clusterStories penalizes very short source stubs against richer stories", () => {
  const now = Date.now();
  const stub = createRawItem(
    "Recent one-sentence AI stub",
    "OpenAI will begin rolling out its cybersecurity testing tool only to critical cyber defenders at first.",
    new Date(now).toISOString()
  );
  const richer = createRawItem(
    "Older detailed AI product story",
    [
      "A company launched a new AI product for enterprise developers.",
      "The rollout starts in preview and includes migration guidance for existing integrations.",
      "It also changes deployment planning for teams that need security reviews before adoption."
    ].join(" "),
    new Date(now - 60 * 60 * 1000).toISOString()
  );

  const clusters = clusterStories([stub, richer], [
    ...sourceConfigs,
    {
      id: "techcrunch-ai",
      name: "TechCrunch AI",
      feedUrl: "https://example.com/techcrunch.xml",
      category: "industry",
      weight: 3,
      extractMode: "feed-first",
      enabled: true
    }
  ]);

  assert.equal(clusters[0]?.title, "Older detailed AI product story");
});
