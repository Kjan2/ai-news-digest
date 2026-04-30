import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/routes/app.js";
import { createRuntime } from "../src/lib/runtime.js";
import type { DigestEntryRecord, RawItem, StoryCluster } from "../src/lib/types.js";

function createTestRuntime(llmOverrides: {
  llmBaseUrl?: string | null;
  llmApiKey?: string | null;
  llmModel?: string | null;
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
    llmModel: llmOverrides.llmModel ?? null
  });
  return {
    runtime,
    cleanup: () => rmSync(tempDir, { recursive: true, force: true })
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

  runtime.repo.replaceClusters(digestDate, [cluster], ids);
  runtime.repo.saveDigest(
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
    runtime.repo.saveDigest("2026-04-29", entries, "hash-1");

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
      "2026-04-29",
      [
        {
          rank: 1,
          title: "Digest with sources",
          shortSummary: "Short summary with enough text to satisfy digest rendering.",
          longSummary: "Long summary with enough detail to satisfy digest rendering and source-link coverage.",
          whyItMatters: "Why it matters text for digest source-link coverage.",
          tags: ["industry"],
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
    assert.ok(payload.item.summary);
    assert.match(payload.item.summary.shortSummary, /developers using AI APIs/);
  } finally {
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
