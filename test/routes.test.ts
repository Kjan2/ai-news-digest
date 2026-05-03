import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/routes/app.js";
import { encryptProviderConfig } from "../src/lib/providerSettings.js";
import { createRuntime } from "../src/lib/runtime.js";
import type { DigestEntryRecord, RawItem, StoryCluster } from "../src/lib/types.js";

function createTestRuntime(llmOverrides: {
  llmBaseUrl?: string | null;
  llmApiKey?: string | null;
  llmModel?: string | null;
  userProviderSettingsSecret?: string | null;
} = {}) {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "ai-news-digest-"));
  const runtime = createRuntime({
    dbPath: path.join(tempDir, "test.sqlite"),
    dataDir: tempDir,
    backupDir: path.join(tempDir, "backups"),
    lockPath: path.join(tempDir, "digest.lock"),
    appBaseUrl: "http://127.0.0.1:3000",
    llmBaseUrl: llmOverrides.llmBaseUrl ?? null,
    llmApiKey: llmOverrides.llmApiKey ?? null,
    llmModel: llmOverrides.llmModel ?? null,
    userProviderSettingsSecret: llmOverrides.userProviderSettingsSecret ?? null
  });
  return {
    runtime,
    cleanup: () => rmSync(tempDir, { recursive: true, force: true })
  };
}

function saveUserProviderSettings(
  runtime: ReturnType<typeof createRuntime>,
  userId: string,
  provider: { baseUrl: string; apiKey: string; model: string }
): void {
  const secret = runtime.env.userProviderSettingsSecret;
  assert.ok(secret);
  runtime.repo.saveUserProviderSettings({
    userId,
    encryptedPayload: encryptProviderConfig(provider, secret),
    displayBaseUrl: provider.baseUrl,
    displayModel: provider.model,
    apiKeyLast4: provider.apiKey.slice(-4),
    validationCheckedAt: "2026-04-29T10:00:00.000Z"
  });
}

function buildFeedXml(title: string, link: string): string {
  const body = `${title} provides enough context to satisfy the feed-text threshold for preview-only digest tests. It covers product rollout timing, integration work, and enough supporting detail to avoid article extraction. Additional sentences keep the snippet comfortably above the minimum text threshold used by the fetcher.`;
  return `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0">
      <channel>
        <title>Test Feed</title>
        <item>
          <title>${title}</title>
          <link>${link}</link>
          <guid>${link}</guid>
          <pubDate>Wed, 29 Apr 2026 10:00:00 GMT</pubDate>
          <description>${body}</description>
        </item>
      </channel>
    </rss>`;
}

function createDigestEntry(overrides: Partial<DigestEntryRecord> = {}): DigestEntryRecord {
  return {
    rank: overrides.rank ?? 1,
    title: overrides.title ?? "Stored digest title",
    shortSummary: overrides.shortSummary ?? "Stored digest short summary with enough detail for route assertions.",
    longSummary: overrides.longSummary ?? "Stored digest long summary with enough supporting detail for the default database digest panel.",
    whyItMatters: overrides.whyItMatters ?? "Stored digest why-it-matters text that is long enough for tests.",
    tags: overrides.tags ?? ["industry"],
    canonicalUrl: overrides.canonicalUrl ?? "https://example.com/stored-digest",
    sourceLinks: overrides.sourceLinks ?? [
      {
        sourceId: "openai-news",
        sourceName: "OpenAI News",
        url: "https://example.com/stored-digest"
      }
    ]
  };
}

function createRawItem(overrides: Partial<RawItem> & Pick<RawItem, "canonicalUrl" | "sourceUrl" | "title">): RawItem {
  const {
    canonicalUrl,
    sourceUrl,
    title,
    sourceId,
    sourceName,
    sourceCategory,
    publishedAt,
    contentText,
    ...rest
  } = overrides;

  return {
    ...rest,
    sourceId: sourceId ?? "openai-news",
    sourceName: sourceName ?? "OpenAI News",
    sourceCategory: sourceCategory ?? "industry",
    guid: canonicalUrl,
    canonicalUrl,
    sourceUrl,
    title,
    publishedAt: publishedAt ?? "2026-04-29T10:00:00.000Z",
    contentText: contentText ?? "Default article body with enough words to render previews and summaries."
  };
}

function addLatestDigestMembership(runtime: ReturnType<typeof createRuntime>, item: RawItem, digestDate = "2026-04-29"): void {
  const ids = runtime.repo.recordRawItems([item]);
  const cluster: StoryCluster = {
    key: `cluster:${item.canonicalUrl}`,
    title: item.title,
    canonicalUrl: item.canonicalUrl,
    category: item.sourceCategory,
    score: 10,
    publishedAt: item.publishedAt,
    items: [item],
    sourceLinks: [
      {
        sourceId: item.sourceId,
        sourceName: item.sourceName,
        url: item.sourceUrl
      }
    ]
  };

  runtime.repo.replaceClusters("daily", digestDate, [cluster], ids);
  runtime.repo.saveDigest(
    "daily",
    digestDate,
    digestDate,
    digestDate,
    [
      {
        rank: 1,
        title: item.title,
        shortSummary: "Digest entry short summary that satisfies the stored digest expectations.",
        longSummary: "Digest entry long summary with enough detail to keep the digest record valid for route tests.",
        whyItMatters: "Digest entry why-it-matters text that is long enough for the stored digest entry.",
        tags: [item.sourceCategory],
        canonicalUrl: item.canonicalUrl,
        sourceLinks: cluster.sourceLinks
      }
    ],
    `digest:${digestDate}:${item.canonicalUrl}`
  );
}

test("health route returns status", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    const app = createApp(runtime);
    const response = await app.request("http://localhost/health");
    assert.equal(response.status, 200);
    const payload = await response.json() as { status: string; sourceCount: number };
    assert.equal(payload.status, "ok");
    assert.ok(payload.sourceCount > 0);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("home page renders the article stream", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    const app = createApp(runtime);
    const response = await app.request("http://localhost/");
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /All Articles/);
    assert.match(html, />Fetch</);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("articles page supports the horizontal row layout", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    const app = createApp(runtime);
    const response = await app.request("http://localhost/articles?layout=rows");
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /article-grid--rows/);
    assert.match(html, /Horizontal/);
    assert.match(html, /<main class="main--wide">/);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("articles page defaults to the wide tile layout", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    const app = createApp(runtime);
    const response = await app.request("http://localhost/articles");
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /article-grid--tiles/);
    assert.match(html, /<main class="main--wide">/);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("digest page renders without a digest", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    const app = createApp(runtime);
    const response = await app.request("http://localhost/digests");
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /No digest yet/);
    assert.match(html, /Database digest/);
    assert.match(html, /layout-switch__option--active">Database digest/);
    assert.doesNotMatch(html, /Preview-only digest/);
    assert.doesNotMatch(html, /Preview digest only/);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("digest page defaults to the stored database digest panel", async () => {
  const { runtime, cleanup } = createTestRuntime({
    userProviderSettingsSecret: "test-secret"
  });
  try {
    runtime.repo.saveDigest("daily", "2026-04-29", "2026-04-29", "2026-04-29", [createDigestEntry()], "stored-digest-hash");
    saveUserProviderSettings(runtime, "alice", {
      baseUrl: "https://user-provider.example/v1",
      apiKey: "user-key-9999",
      model: "user-model"
    });

    const app = createApp(runtime);
    const response = await app.request("http://localhost/digests", {
      headers: {
        "X-Forwarded-User": "alice"
      }
    });
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /Database digest/);
    assert.match(html, /Preview with my model/);
    assert.match(html, /layout-switch__option--active">Database digest/);
    assert.match(html, /Stored digest short summary/);
    assert.doesNotMatch(html, /Preview-only digest/);
    assert.doesNotMatch(html, /Preview digest only/);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("archive digest page does not show the preview mode switcher", async () => {
  const { runtime, cleanup } = createTestRuntime({
    userProviderSettingsSecret: "test-secret"
  });
  try {
    runtime.repo.saveDigest("daily", "2026-04-29", "2026-04-29", "2026-04-29", [createDigestEntry()], "stored-digest-hash");
    const app = createApp(runtime);
    const response = await app.request("http://localhost/digest/2026-04-29", {
      headers: {
        "X-Forwarded-User": "alice"
      }
    });
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /Stored digest short summary/);
    assert.doesNotMatch(html, /Database digest/);
    assert.doesNotMatch(html, /Preview with my model/);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("latest digest api returns 404 before first digest", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    const app = createApp(runtime);
    const response = await app.request("http://localhost/api/digests/latest");
    assert.equal(response.status, 404);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("digest api returns latest stored digest", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    const entries: DigestEntryRecord[] = [
      {
        rank: 1,
        title: "Test title",
        shortSummary: "Short summary with enough text to satisfy expected shape.",
        longSummary: "Long summary with enough detail to satisfy expected shape for the stored digest entry.",
        whyItMatters: "Why it matters text that is long enough for the stored record.",
        tags: ["industry"],
        canonicalUrl: "https://example.com/story",
        sourceLinks: [
          {
            sourceId: "openai-news",
            sourceName: "OpenAI News",
            url: "https://example.com/story"
          }
        ]
      }
    ];
    runtime.repo.saveDigest("daily", "2026-04-29", "2026-04-29", "2026-04-29", entries, "hash-1");

    const app = createApp(runtime);
    const response = await app.request("http://localhost/api/digests/latest");
    assert.equal(response.status, 200);
    const payload = await response.json() as { digestDate: string; entries: Array<{ title: string }> };
    assert.equal(payload.digestDate, "2026-04-29");
    assert.equal(payload.entries[0]?.title, "Test title");
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("weekly digest routes and api return the latest weekly archive", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    runtime.repo.saveDigest(
      "daily",
      "2026-04-20",
      "2026-04-20",
      "2026-04-20",
      [createDigestEntry({ title: "Daily overlapping digest" })],
      "daily-overlap"
    );
    runtime.repo.saveDigest(
      "weekly",
      "2026-04-20",
      "2026-04-20",
      "2026-04-26",
      [createDigestEntry({ title: "Weekly overlapping digest" })],
      "weekly-overlap"
    );

    const app = createApp(runtime);
    const pageResponse = await app.request("http://localhost/digests/weekly");
    const html = await pageResponse.text();
    assert.equal(pageResponse.status, 200);
    assert.match(html, /Weekly Digest/);
    assert.match(html, /April 20-26, 2026/);
    assert.match(html, /Weekly overlapping digest/);
    assert.doesNotMatch(html, /Daily overlapping digest/);

    const apiResponse = await app.request("http://localhost/api/digests/weekly/latest");
    assert.equal(apiResponse.status, 200);
    const payload = await apiResponse.json() as { digestKind: string; digestDate: string; periodEnd: string; entries: Array<{ title: string }> };
    assert.equal(payload.digestKind, "weekly");
    assert.equal(payload.digestDate, "2026-04-20");
    assert.equal(payload.periodEnd, "2026-04-26");
    assert.equal(payload.entries[0]?.title, "Weekly overlapping digest");
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("legacy digest routes remain daily-only", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    runtime.repo.saveDigest(
      "daily",
      "2026-04-20",
      "2026-04-20",
      "2026-04-20",
      [createDigestEntry({ title: "Daily route digest" })],
      "daily-route"
    );
    runtime.repo.saveDigest(
      "weekly",
      "2026-04-20",
      "2026-04-20",
      "2026-04-26",
      [createDigestEntry({ title: "Weekly route digest" })],
      "weekly-route"
    );

    const app = createApp(runtime);
    const response = await app.request("http://localhost/api/digests/latest");
    assert.equal(response.status, 200);
    const payload = await response.json() as { digestKind: string; entries: Array<{ title: string }> };
    assert.equal(payload.digestKind, "daily");
    assert.equal(payload.entries[0]?.title, "Daily route digest");
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("articles api returns stored raw items", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    const rawItems: RawItem[] = [
      {
        sourceId: "openai-news",
        sourceName: "OpenAI News",
        sourceCategory: "industry",
        guid: "guid-1",
        canonicalUrl: "https://example.com/article-1",
        sourceUrl: "https://example.com/article-1",
        title: "A stored article",
        publishedAt: "2026-04-29T10:00:00.000Z",
        contentText: "This is a stored article body with enough words to generate a reasonable preview sentence."
      }
    ];
    runtime.repo.recordRawItems(rawItems);

    const app = createApp(runtime);
    const response = await app.request("http://localhost/api/articles");
    assert.equal(response.status, 200);
    const payload = await response.json() as Array<{ title: string }>;
    assert.equal(payload[0]?.title, "A stored article");
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("articles api excludes arxiv sources by default and can include them on request", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    runtime.repo.recordRawItems([
      createRawItem({
        canonicalUrl: "https://example.com/non-arxiv",
        sourceUrl: "https://example.com/non-arxiv",
        title: "Platform launch article"
      }),
      createRawItem({
        canonicalUrl: "https://example.com/arxiv-paper",
        sourceUrl: "https://example.com/arxiv-paper",
        title: "Arxiv paper article",
        sourceId: "arxiv-cs-ai",
        sourceName: "arXiv cs.AI",
        sourceCategory: "research"
      })
    ]);

    const app = createApp(runtime);

    const defaultResponse = await app.request("http://localhost/api/articles");
    assert.equal(defaultResponse.status, 200);
    const defaultPayload = await defaultResponse.json() as Array<{ title: string }>;
    assert.deepEqual(defaultPayload.map((item) => item.title), ["Platform launch article"]);

    const includeArxivResponse = await app.request("http://localhost/api/articles?excludeArxiv=0");
    assert.equal(includeArxivResponse.status, 200);
    const includeArxivPayload = await includeArxivResponse.json() as Array<{ title: string }>;
    assert.deepEqual(
      includeArxivPayload.map((item) => item.title).sort(),
      ["Arxiv paper article", "Platform launch article"]
    );
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("articles api applies summary and latest-digest filters", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    const includedItem = createRawItem({
      canonicalUrl: "https://example.com/article-filtered",
      sourceUrl: "https://example.com/article-filtered",
      title: "Included filtered article",
      contentText: "Included filtered article explains a release that belongs in the latest digest."
    });
    const excludedItem = createRawItem({
      canonicalUrl: "https://example.com/article-other",
      sourceUrl: "https://example.com/article-other",
      title: "Other article",
      contentText: "Other article stays outside the latest digest."
    });

    runtime.repo.recordRawItems([includedItem, excludedItem]);
    const stored = runtime.repo.listRecentRawItems();
    const includedStored = stored.find((item) => item.canonicalUrl === includedItem.canonicalUrl);
    assert.ok(includedStored);
    runtime.repo.saveArticleSummary(includedStored.id, {
      title: includedStored.title,
      shortSummary: "Stored summary for the included article.",
      longSummary: "Stored long summary for the included article with enough detail for the API test case.",
      whyItMatters: "This included article matters for the API filter test.",
      tags: ["industry"]
    });
    addLatestDigestMembership(runtime, includedItem);

    const app = createApp(runtime);
    const response = await app.request("http://localhost/api/articles?summary=digested&included=latest_digest");
    assert.equal(response.status, 200);
    const payload = await response.json() as Array<{ title: string; includedInLatestDigest: boolean }>;
    assert.equal(payload.length, 1);
    assert.equal(payload[0]?.title, "Included filtered article");
    assert.equal(payload[0]?.includedInLatestDigest, true);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("articles api can exclude additional sources", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    runtime.repo.recordRawItems([
      createRawItem({
        canonicalUrl: "https://example.com/openai-story",
        sourceUrl: "https://example.com/openai-story",
        title: "OpenAI story",
        sourceId: "openai-news",
        sourceName: "OpenAI News",
        sourceCategory: "industry"
      }),
      createRawItem({
        canonicalUrl: "https://example.com/deepmind-story",
        sourceUrl: "https://example.com/deepmind-story",
        title: "DeepMind story",
        sourceId: "deepmind-news",
        sourceName: "Google DeepMind",
        sourceCategory: "industry"
      })
    ]);

    const app = createApp(runtime);
    const response = await app.request("http://localhost/api/articles?excludeSource=openai-news");
    assert.equal(response.status, 200);
    const payload = await response.json() as Array<{ title: string }>;
    assert.deepEqual(payload.map((item) => item.title), ["DeepMind story"]);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("articles page preserves filters, shows digest membership, and links to the internal reader", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    const includedItem = createRawItem({
      canonicalUrl: "https://example.com/alpha",
      sourceUrl: "https://example.com/alpha",
      title: "Alpha release"
    });
    const otherItem = createRawItem({
      canonicalUrl: "https://example.com/beta",
      sourceUrl: "https://example.com/beta",
      title: "Beta research note",
      sourceId: "microsoft-research-blog",
      sourceName: "Microsoft Research Blog",
      sourceCategory: "research"
    });

    runtime.repo.recordRawItems([includedItem, otherItem]);
    const stored = runtime.repo.listRecentRawItems();
    const includedStored = stored.find((item) => item.canonicalUrl === includedItem.canonicalUrl);
    assert.ok(includedStored);
    runtime.repo.saveArticleSummary(includedStored.id, {
      title: "Alpha release summary",
      shortSummary: "Alpha release summary highlights the developer rollout details.",
      longSummary: "Alpha release summary expands on rollout timing, migration work, and operational changes for teams.",
      whyItMatters: "Alpha release affects developer rollout planning.",
      tags: ["industry"]
    });
    addLatestDigestMembership(runtime, includedItem);

    const app = createApp(runtime);
    const response = await app.request("http://localhost/articles?q=Alpha&summary=digested&included=latest_digest");
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Showing 1/);
    assert.match(html, /In digest 2026-04-29/);
    assert.match(html, /aria-label="Read in reader"/);
    assert.match(html, /returnTo=%2Farticles%3Fq%3DAlpha%26summary%3Ddigested%26included%3Dlatest_digest/);
    assert.doesNotMatch(html, /Open original/);
    assert.doesNotMatch(html, /Beta research note/);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("articles page renders excluded sources as a compact dropdown", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    runtime.repo.recordRawItems([
      createRawItem({
        canonicalUrl: "https://example.com/excluded-ui",
        sourceUrl: "https://example.com/excluded-ui",
        title: "Excluded source UI story",
        sourceId: "deepmind-news",
        sourceName: "Google DeepMind",
        sourceCategory: "industry"
      })
    ]);

    const app = createApp(runtime);
    const response = await app.request("http://localhost/articles?excludeSource=openai-news&source=deepmind-news");
    assert.equal(response.status, 200);
    const html = await response.text();

    assert.match(html, /<legend class="filter-label">Excluded sources<\/legend>/);
    assert.match(html, /<details class="source-exclusion-dropdown">/);
    assert.match(html, /<span>1 extra source hidden<\/span>/);
    assert.match(html, /name="excludeSource"[\s\S]*value="openai-news"[\s\S]*checked/);
    assert.match(html, /value="deepmind-news"[\s\S]*disabled/);
    assert.doesNotMatch(html, /<select name="excludeSource"/);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("article reader defaults to digest view and preserves the return path", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    const rawItem = createRawItem({
      canonicalUrl: "https://example.com/reader-digest",
      sourceUrl: "https://example.com/reader-digest",
      title: "Reader digest article",
      contentText: "Reader digest article explains a release and the wider rollout context for teams adopting the change."
    });
    runtime.repo.recordRawItems([rawItem]);
    const item = runtime.repo.listRecentRawItems(1)[0];
    assert.ok(item);
    runtime.repo.saveArticleSummary(item.id, {
      title: "Reader digest summary",
      shortSummary: "Reader digest summary explains the release in a tighter form.",
      longSummary: "Reader digest long summary expands on the rollout, migration work, and operational planning teams should expect.",
      whyItMatters: "This reader summary matters for teams planning their adoption work.",
      tags: ["industry"]
    });

    const app = createApp(runtime);
    const response = await app.request(`http://localhost/articles/${item.id}?returnTo=/articles%3Fq%3DReader`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Article Reader/);
    assert.match(html, /Digest view/);
    assert.match(html, /Back to articles/);
    assert.match(html, /href="\/articles\?q=Reader"/);
    assert.match(html, /hx-post="\/articles\/\d+\/reader-toggle"/);
    assert.match(html, /class="reader-heading__link" href="https:\/\/example\.com\/reader-digest"/);
    assert.match(html, /Reader digest summary/);
    assert.doesNotMatch(html, /Open original/);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("article reader falls back to raw view when no summary exists", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    runtime.repo.recordRawItems([
      createRawItem({
        canonicalUrl: "https://example.com/reader-raw",
        sourceUrl: "https://example.com/reader-raw",
        title: "Reader raw article",
        contentText: "Reader raw article explains one thing. It adds more context for readers who need the longer text. It finishes with a clear operational takeaway."
      })
    ]);
    const item = runtime.repo.listRecentRawItems(1)[0];
    assert.ok(item);

    const app = createApp(runtime);
    const response = await app.request(`http://localhost/articles/${item.id}?view=digested&returnTo=/articles`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Raw article/);
    assert.match(html, /Reader raw article explains one thing\./);
    assert.match(html, /Digest view will appear after a summary is generated\./);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("reader toggle digests a raw article inside the reader", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    runtime.repo.recordRawItems([
      createRawItem({
        canonicalUrl: "https://example.com/reader-toggle",
        sourceUrl: "https://example.com/reader-toggle",
        title: "Reader toggle article",
        contentText:
          "Reader toggle article explains a new platform launch and why it matters for developers building AI integrations."
      })
    ]);
    const item = runtime.repo.listRecentRawItems(1)[0];
    assert.ok(item);

    const form = new FormData();
    form.set("view", "digested");
    form.set("returnTo", "/articles?q=Reader");

    const app = createApp(runtime);
    const response = await app.request(`http://localhost/articles/${item.id}/reader-toggle`, {
      method: "POST",
      body: form
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("HX-Push-Url"), `/articles/${item.id}?view=digested&returnTo=%2Farticles%3Fq%3DReader`);

    const html = await response.text();
    assert.match(html, /Digest view/);
    assert.match(html, /Reader toggle article/);
    assert.match(html, /why it matters for developers building ai integrations/i);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("digest page renders supporting source links", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    runtime.repo.saveDigest(
      "daily",
      "2026-04-29",
      "2026-04-29",
      "2026-04-29",
      [
        {
          rank: 1,
          title: "Digest with sources",
          shortSummary: "Lead summary explains the product launch and the customer segment affected by the rollout.",
          longSummary: "Supporting detail covers preview availability, migration work for existing integrations, and the deployment timing teams need to plan around.",
          whyItMatters: "This item could create near-term migration and rollout work for teams already shipping AI products.",
          tags: ["industry", "fallback"],
          canonicalUrl: "https://example.com/digest-source",
          sourceLinks: [
            {
              sourceId: "openai-news",
              sourceName: "OpenAI News",
              url: "https://example.com/digest-source"
            },
            {
              sourceId: "deepmind-news",
              sourceName: "Google DeepMind",
              url: "https://example.com/digest-source-2"
            }
          ]
        }
      ],
      "digest-source-hash"
    );

    const app = createApp(runtime);
    const response = await app.request("http://localhost/digests");
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Lead summary explains the product launch/i);
    assert.match(html, /Supporting detail covers preview availability/i);
    assert.match(html, /Why it matters/i);
    assert.match(html, /Fallback summary/i);
    assert.match(html, /Sources/);
    assert.match(html, /OpenAI News/);
    assert.match(html, /Google DeepMind/);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("status strip warns when the latest fetch had source failures", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    const jobRunId = runtime.repo.createJobRun("2026-04-29T10:00:00.000Z", "fetch");
    runtime.repo.saveJobRunSourceResults(jobRunId, [
      {
        sourceId: "openai-news",
        status: "success",
        itemCount: 3,
        errorText: null
      },
      {
        sourceId: "deepmind-news",
        status: "error",
        itemCount: 0,
        errorText: "Source timed out"
      }
    ]);
    runtime.repo.finishJobRun(jobRunId, "fetched", "Fetched 3 raw articles from 2 sources.", 3);

    const app = createApp(runtime);
    const response = await app.request("http://localhost/articles");
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Latest fetch completed with 1 source failure\./);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("single article summarize api returns a fallback summary when llm is not configured", async () => {
  const { runtime, cleanup } = createTestRuntime();
  const originalWarn = console.warn;
  const warnings: string[] = [];
  console.warn = (...args) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    runtime.repo.recordRawItems([
      {
        sourceId: "openai-news",
        sourceName: "OpenAI News",
        sourceCategory: "industry",
        guid: "guid-2",
        canonicalUrl: "https://example.com/article-2",
        sourceUrl: "https://example.com/article-2",
        title: "Single article title",
        publishedAt: "2026-04-29T10:00:00.000Z",
        contentText: "Single article title. This article explains a new model launch and why it matters for developers using AI APIs."
      }
    ]);
    const item = runtime.repo.listRecentRawItems(1)[0];
    assert.ok(item);

    const app = createApp(runtime);
    const response = await app.request(`http://localhost/api/articles/${item.id}/summarize`, {
      method: "POST"
    });
    assert.equal(response.status, 200);
    const payload = await response.json() as {
      item: { summary: { shortSummary: string } | null };
      summary: { tags: string[] };
    };
    assert.ok(payload.summary.tags.includes("fallback"));
    assert.equal("diagnostics" in payload.summary, false);
    assert.ok(payload.item.summary);
    assert.match(payload.item.summary.shortSummary, /developers using AI APIs/);
    assert.ok(warnings.some((warning) => warning.includes("[summary-fallback]") && warning.includes("scope=article")));
    assert.ok(warnings.some((warning) => warning.includes("reason=provider_not_configured")));
  } finally {
    console.warn = originalWarn;
    runtime.db.close();
    cleanup();
  }
});

test("digest refresh logs fallback diagnostics and keeps API responses diagnostic-free", async () => {
  const { runtime, cleanup } = createTestRuntime({
    llmBaseUrl: "https://provider.example/v1",
    llmApiKey: "test-key",
    llmModel: "test-model"
  });
  runtime.env.digestSize = 1;
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const originalInfo = console.info;
  const warnings: string[] = [];
  const infos: string[] = [];

  console.warn = (...args) => {
    warnings.push(args.map(String).join(" "));
  };
  console.info = (...args) => {
    infos.push(args.map(String).join(" "));
  };
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/chat/completions")) {
      return new Response(
        JSON.stringify({
          error: {
            code: "insufficient_quota",
            message: "Provider quota exceeded"
          }
        }),
        {
          status: 429,
          headers: {
            "content-type": "application/json"
          }
        }
      );
    }

    return new Response(
      buildFeedXml(`Digest feed item for ${url}`, `${url.replace(/\/+$/, "")}/digest-story`),
      {
        status: 200,
        headers: {
          "content-type": "application/rss+xml"
        }
      }
    );
  };

  try {
    const app = createApp(runtime);
    const refreshResponse = await app.request("http://localhost/api/refresh", {
      method: "POST"
    });
    assert.equal(refreshResponse.status, 200);
    const refreshPayload = await refreshResponse.json() as {
      fallbackCount: number;
      fallbackReasons: string[];
    };
    assert.equal(refreshPayload.fallbackCount, 1);
    assert.deepEqual(refreshPayload.fallbackReasons, ["provider_request_failed"]);

    assert.ok(warnings.some((warning) =>
      warning.includes("[summary-fallback]") &&
      warning.includes("scope=digest") &&
      warning.includes("reason=provider_request_failed") &&
      warning.includes("provider=http_error") &&
      warning.includes("status=429") &&
      warning.includes("code=insufficient_quota")
    ));
    assert.ok(infos.some((info) =>
      info.includes("[digest-summary]") &&
      info.includes("model_count=0") &&
      info.includes("fallback_count=1") &&
      info.includes("provider_request_failed:1")
    ));

    const digestResponse = await app.request("http://localhost/api/digests/latest");
    assert.equal(digestResponse.status, 200);
    const digestPayload = await digestResponse.json() as {
      entries: Array<Record<string, unknown>>;
    };
    assert.equal(digestPayload.entries.length, 1);
    assert.equal("diagnostics" in digestPayload.entries[0]!, false);

    const dbColumns = runtime.db
      .prepare("PRAGMA table_info(digest_entries)")
      .all() as Array<{ name: string }>;
    assert.equal(dbColumns.some((column) => column.name === "diagnostics"), false);
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    console.info = originalInfo;
    runtime.db.close();
    cleanup();
  }
});

test("article toggle replaces the raw tile with the digested tile", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    runtime.repo.recordRawItems([
      {
        sourceId: "openai-news",
        sourceName: "OpenAI News",
        sourceCategory: "industry",
        guid: "guid-3",
        canonicalUrl: "https://example.com/article-3",
        sourceUrl: "https://example.com/article-3",
        title: "Toggle article title",
        publishedAt: "2026-04-29T10:00:00.000Z",
        contentText: "Toggle article title. This article explains a new API release and why it matters for agent builders."
      }
    ]);
    const item = runtime.repo.listRecentRawItems(1)[0];
    assert.ok(item);

    const form = new FormData();
    form.set("view", "digested");

    const app = createApp(runtime);
    const response = await app.request(`http://localhost/articles/${item.id}/toggle`, {
      method: "POST",
      body: form
    });
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Digested/);
    assert.doesNotMatch(html, /fallback/);
    assert.match(html, /why it matters for agent builders/i);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("article toggle refreshes an existing fallback summary when llm is configured", async () => {
  const { runtime, cleanup } = createTestRuntime({
    llmBaseUrl: "https://example.com",
    llmApiKey: "test-key",
    llmModel: "test-model"
  });
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                title: "Refreshed article title",
                shortSummary: "A refreshed short summary explains the product update and the teams affected by the rollout.",
                longSummary:
                  "The refreshed long summary focuses on rollout timing, migration planning, and the integration work teams should schedule before adopting the update.",
                whyItMatters: "This update affects adoption planning for teams already building on the platform.",
                tags: ["industry"]
              })
            }
          }
        ]
      }),
      {
        status: 200,
        headers: {
          "content-type": "application/json"
        }
      }
    );

  try {
    runtime.repo.recordRawItems([
      {
        sourceId: "openai-news",
        sourceName: "OpenAI News",
        sourceCategory: "industry",
        guid: "guid-4",
        canonicalUrl: "https://example.com/article-4",
        sourceUrl: "https://example.com/article-4",
        title: "Fallback refresh article",
        publishedAt: "2026-04-29T10:00:00.000Z",
        contentText:
          "Fallback refresh article. This article explains a platform change, covers rollout timing, and highlights migration work for integrators."
      }
    ]);
    const item = runtime.repo.listRecentRawItems(1)[0];
    assert.ok(item);

    runtime.repo.saveArticleSummary(item.id, {
      title: item.title,
      shortSummary: "Fallback short summary about rollout timing and migration work.",
      longSummary: "Fallback preview text appears at the start of this stored expand section.",
      whyItMatters: "This item appears material to the current AI product and platform landscape.",
      tags: ["industry", "fallback"]
    });

    const form = new FormData();
    form.set("view", "digested");

    const app = createApp(runtime);
    const response = await app.request(`http://localhost/articles/${item.id}/toggle`, {
      method: "POST",
      body: form
    });
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Refreshed article title/);
    assert.match(html, /refreshed long summary focuses on rollout timing/i);
    assert.doesNotMatch(html, /Fallback preview text appears at the start/i);

    const updated = runtime.repo.getArticleListItemById(item.id);
    assert.ok(updated?.summary);
    assert.deepEqual(updated.summary.tags, ["industry"]);
    assert.match(updated.summary.longSummary, /integration work teams should schedule/i);
  } finally {
    globalThis.fetch = originalFetch;
    runtime.db.close();
    cleanup();
  }
});

test("provider settings page requires X-Forwarded-User", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    const app = createApp(runtime);
    const response = await app.request("http://localhost/settings/provider");
    assert.equal(response.status, 400);
    assert.match(await response.text(), /X-Forwarded-User/);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("provider settings can be saved and deleted for the authenticated proxy user", async () => {
  const { runtime, cleanup } = createTestRuntime({
    userProviderSettingsSecret: "test-secret"
  });
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (input) => {
    assert.match(String(input), /https:\/\/user-provider\.example\/v1\/chat\/completions/);
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: "ok" } }]
      }),
      {
        status: 200,
        headers: {
          "content-type": "application/json"
        }
      }
    );
  };

  try {
    const app = createApp(runtime);
    const form = new FormData();
    form.set("baseUrl", "https://user-provider.example/v1/");
    form.set("model", "custom-model");
    form.set("apiKey", "secret-key-1234");

    const saveResponse = await app.request("http://localhost/settings/provider", {
      method: "POST",
      headers: {
        "X-Forwarded-User": "alice"
      },
      body: form
    });
    assert.equal(saveResponse.status, 200);
    const saveHtml = await saveResponse.text();
    assert.match(saveHtml, /saved and validated/i);
    assert.match(saveHtml, /ends with 1234/i);

    const stored = runtime.repo.getStoredUserProviderSettings("alice");
    assert.equal(stored?.displayBaseUrl, "https://user-provider.example/v1");
    assert.equal(stored?.displayModel, "custom-model");

    const deleteResponse = await app.request("http://localhost/settings/provider/delete", {
      method: "POST",
      headers: {
        "X-Forwarded-User": "alice"
      }
    });
    assert.equal(deleteResponse.status, 200);
    assert.equal(runtime.repo.getStoredUserProviderSettings("alice"), null);
    assert.match(await deleteResponse.text(), /Future actions now use the server default provider/i);
  } finally {
    globalThis.fetch = originalFetch;
    runtime.db.close();
    cleanup();
  }
});

test("provider settings save fails cleanly when validation fails", async () => {
  const { runtime, cleanup } = createTestRuntime({
    userProviderSettingsSecret: "test-secret"
  });
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () =>
    new Response("invalid credentials", {
      status: 401
    });

  try {
    const app = createApp(runtime);
    const form = new FormData();
    form.set("baseUrl", "https://broken-provider.example/v1");
    form.set("model", "bad-model");
    form.set("apiKey", "bad-key");

    const response = await app.request("http://localhost/settings/provider", {
      method: "POST",
      headers: {
        "X-Forwarded-User": "alice"
      },
      body: form
    });
    assert.equal(response.status, 400);
    assert.match(await response.text(), /invalid credentials/i);
    assert.equal(runtime.repo.getStoredUserProviderSettings("alice"), null);
  } finally {
    globalThis.fetch = originalFetch;
    runtime.db.close();
    cleanup();
  }
});

test("provider settings save and delete are disabled when the secret is absent", async () => {
  const { runtime, cleanup } = createTestRuntime();
  try {
    const app = createApp(runtime);
    const pageResponse = await app.request("http://localhost/settings/provider", {
      headers: {
        "X-Forwarded-User": "alice"
      }
    });
    assert.equal(pageResponse.status, 200);
    assert.match(await pageResponse.text(), /USER_PROVIDER_SETTINGS_SECRET/);

    const form = new FormData();
    form.set("baseUrl", "https://user-provider.example/v1");
    form.set("model", "custom-model");
    form.set("apiKey", "secret-key");

    const saveResponse = await app.request("http://localhost/settings/provider", {
      method: "POST",
      headers: {
        "X-Forwarded-User": "alice"
      },
      body: form
    });
    assert.equal(saveResponse.status, 503);
    assert.match(await saveResponse.text(), /Saving is disabled/i);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

test("article summarize with saved user provider returns preview content and does not persist shared summaries", async () => {
  const { runtime, cleanup } = createTestRuntime({
    llmBaseUrl: "https://global-provider.example/v1",
    llmApiKey: "global-key",
    llmModel: "global-model",
    userProviderSettingsSecret: "test-secret"
  });
  const originalFetch = globalThis.fetch;
  const fetchUrls: string[] = [];

  globalThis.fetch = async (input) => {
    fetchUrls.push(String(input));
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                title: "User preview summary",
                shortSummary: "This preview summary comes from the saved user provider and should not be persisted.",
                longSummary: "The saved user provider generated this longer preview summary for the article. It stays preview-only and never enters shared article_summaries storage.",
                whyItMatters: "This verifies per-user preview behavior for authenticated reverse-proxy users.",
                tags: ["industry"]
              })
            }
          }
        ]
      }),
      {
        status: 200,
        headers: {
          "content-type": "application/json"
        }
      }
    );
  };

  try {
    runtime.repo.recordRawItems([
      createRawItem({
        canonicalUrl: "https://example.com/user-preview-article",
        sourceUrl: "https://example.com/user-preview-article",
        title: "User preview article",
        contentText: "User preview article covers rollout timing and migration work for developers integrating the change."
      })
    ]);
    const item = runtime.repo.listRecentRawItems(1)[0];
    assert.ok(item);
    saveUserProviderSettings(runtime, "alice", {
      baseUrl: "https://user-provider.example/v1",
      apiKey: "user-key-9999",
      model: "user-model"
    });

    const app = createApp(runtime);
    const response = await app.request(`http://localhost/api/articles/${item.id}/summarize`, {
      method: "POST",
      headers: {
        "X-Forwarded-User": "alice"
      }
    });
    assert.equal(response.status, 200);
    const payload = await response.json() as {
      item: { summary: { title: string; previewOnly?: boolean } | null };
      previewOnly: boolean;
    };
    assert.equal(payload.previewOnly, true);
    assert.equal(payload.item.summary?.previewOnly, true);
    assert.equal(payload.item.summary?.title, "User preview summary");
    assert.equal(runtime.repo.getArticleListItemById(item.id)?.summary, null);
    assert.ok(fetchUrls.some((url) => url.includes("https://user-provider.example/v1/chat/completions")));
    assert.ok(fetchUrls.every((url) => !url.includes("https://global-provider.example/v1/chat/completions")));
  } finally {
    globalThis.fetch = originalFetch;
    runtime.db.close();
    cleanup();
  }
});

test("article summarize without saved user settings persists the shared summary", async () => {
  const { runtime, cleanup } = createTestRuntime({
    llmBaseUrl: "https://global-provider.example/v1",
    llmApiKey: "global-key",
    llmModel: "global-model",
    userProviderSettingsSecret: "test-secret"
  });
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (input) => {
    assert.match(String(input), /https:\/\/global-provider\.example\/v1\/chat\/completions/);
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                title: "Global summary title",
                shortSummary: "This shared summary uses the server default provider because no saved user settings exist.",
                longSummary: "The server default provider generated this shared summary, so it should be written to article_summaries for later readers.",
                whyItMatters: "This keeps the existing persistence behavior when there is no per-user provider override.",
                tags: ["industry"]
              })
            }
          }
        ]
      }),
      {
        status: 200,
        headers: {
          "content-type": "application/json"
        }
      }
    );
  };

  try {
    runtime.repo.recordRawItems([
      createRawItem({
        canonicalUrl: "https://example.com/global-summary-article",
        sourceUrl: "https://example.com/global-summary-article",
        title: "Global summary article",
        contentText: "Global summary article covers a release that should persist through the shared summary path."
      })
    ]);
    const item = runtime.repo.listRecentRawItems(1)[0];
    assert.ok(item);

    const app = createApp(runtime);
    const response = await app.request(`http://localhost/api/articles/${item.id}/summarize`, {
      method: "POST",
      headers: {
        "X-Forwarded-User": "bob"
      }
    });
    assert.equal(response.status, 200);
    const payload = await response.json() as { previewOnly: boolean };
    assert.equal(payload.previewOnly, false);
    assert.equal(runtime.repo.getArticleListItemById(item.id)?.summary?.title, "Global summary title");
  } finally {
    globalThis.fetch = originalFetch;
    runtime.db.close();
    cleanup();
  }
});

test("full digest preview uses the saved user provider and does not create shared rows", async () => {
  const { runtime, cleanup } = createTestRuntime({
    llmBaseUrl: "https://global-provider.example/v1",
    llmApiKey: "global-key",
    llmModel: "global-model",
    userProviderSettingsSecret: "test-secret"
  });
  const originalFetch = globalThis.fetch;
  const fetchUrls: string[] = [];

  globalThis.fetch = async (input) => {
    const url = String(input);
    fetchUrls.push(url);
    if (url.includes("/chat/completions")) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  title: "Preview digest entry",
                  shortSummary: "Preview digest entry short summary generated by the saved user provider.",
                  longSummary: "Preview digest entry long summary generated during the manual preview flow. It should never be written to shared digest tables or job history.",
                  whyItMatters: "This verifies the preview-only full digest path.",
                  tags: ["industry"]
                })
              }
            }
          ]
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json"
          }
        }
      );
    }

    return new Response(
      buildFeedXml(`Feed item for ${url}`, `${url.replace(/\/+$/, "")}/story`),
      {
        status: 200,
        headers: {
          "content-type": "application/rss+xml"
        }
      }
    );
  };

  try {
    saveUserProviderSettings(runtime, "alice", {
      baseUrl: "https://user-provider.example/v1",
      apiKey: "user-key-9999",
      model: "user-model"
    });

    const app = createApp(runtime);
    const response = await app.request("http://localhost/api/digests/preview", {
      method: "POST",
      headers: {
        "X-Forwarded-User": "alice"
      }
    });
    assert.equal(response.status, 200);
    const payload = await response.json() as {
      previewOnly: boolean;
      providerSource: string;
      entryCount: number;
    };
    assert.equal(payload.previewOnly, true);
    assert.equal(payload.providerSource, "user");
    assert.ok(payload.entryCount > 0);
    assert.ok(fetchUrls.some((url) => url.includes("https://user-provider.example/v1/chat/completions")));
    assert.ok(fetchUrls.every((url) => !url.includes("https://global-provider.example/v1/chat/completions")));

    const counts = {
      digests: (runtime.db.prepare("SELECT COUNT(*) AS count FROM digests").get() as { count: number }).count,
      digestEntries: (runtime.db.prepare("SELECT COUNT(*) AS count FROM digest_entries").get() as { count: number }).count,
      clusters: (runtime.db.prepare("SELECT COUNT(*) AS count FROM clusters").get() as { count: number }).count,
      clusterItems: (runtime.db.prepare("SELECT COUNT(*) AS count FROM cluster_items").get() as { count: number }).count,
      jobRuns: (runtime.db.prepare("SELECT COUNT(*) AS count FROM job_runs").get() as { count: number }).count
    };
    assert.deepEqual(counts, {
      digests: 0,
      digestEntries: 0,
      clusters: 0,
      clusterItems: 0,
      jobRuns: 0
    });
  } finally {
    globalThis.fetch = originalFetch;
    runtime.db.close();
    cleanup();
  }
});

test("html digest preview returns unified preview panel with saved user provider", async () => {
  const { runtime, cleanup } = createTestRuntime({
    llmBaseUrl: "https://global-provider.example/v1",
    llmApiKey: "global-key",
    llmModel: "global-model",
    userProviderSettingsSecret: "test-secret"
  });
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/chat/completions")) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  title: "HTML preview digest entry",
                  shortSummary: "HTML preview short summary generated by the saved user provider.",
                  longSummary: "HTML preview long summary generated during the manual preview flow.",
                  whyItMatters: "This verifies the unified preview panel.",
                  tags: ["industry"]
                })
              }
            }
          ]
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json"
          }
        }
      );
    }

    return new Response(buildFeedXml(`Feed item for ${url}`, `${url.replace(/\/+$/, "")}/story`), {
      status: 200,
      headers: {
        "content-type": "application/rss+xml"
      }
    });
  };

  try {
    saveUserProviderSettings(runtime, "alice", {
      baseUrl: "https://user-provider.example/v1",
      apiKey: "user-key-9999",
      model: "user-model"
    });

    const app = createApp(runtime);
    const response = await app.request("http://localhost/digests/preview", {
      method: "POST",
      headers: {
        "X-Forwarded-User": "alice"
      }
    });
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /id="digest-mode-panel"/);
    assert.match(html, /Database digest/);
    assert.match(html, /layout-switch__option layout-switch__option--active"[^>]*>Preview with my model/);
    assert.match(html, /HTML preview short summary/);
    assert.match(html, /Preview only/);
    assert.doesNotMatch(html, /Preview-only digest/);
  } finally {
    globalThis.fetch = originalFetch;
    runtime.db.close();
    cleanup();
  }
});

test("html digest preview without saved user provider returns settings hint and does not generate", async () => {
  const { runtime, cleanup } = createTestRuntime({
    llmBaseUrl: "https://global-provider.example/v1",
    llmApiKey: "global-key",
    llmModel: "global-model",
    userProviderSettingsSecret: "test-secret"
  });
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response("", { status: 500 });
  };

  try {
    runtime.repo.saveDigest("daily", "2026-04-29", "2026-04-29", "2026-04-29", [createDigestEntry()], "stored-digest-hash");
    const app = createApp(runtime);
    const response = await app.request("http://localhost/digests/preview", {
      method: "POST",
      headers: {
        "X-Forwarded-User": "alice"
      }
    });
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.equal(fetchCount, 0);
    assert.match(html, /Preview with my model requires saved provider settings/);
    assert.match(html, /href="\/settings\/provider"/);
    assert.match(html, /Stored digest short summary/);
  } finally {
    globalThis.fetch = originalFetch;
    runtime.db.close();
    cleanup();
  }
});
