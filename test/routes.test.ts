import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/routes/app.js";
import { createRuntime } from "../src/lib/runtime.js";
import type { DigestEntryRecord, RawItem } from "../src/lib/types.js";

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
