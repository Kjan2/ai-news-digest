import test from "node:test";
import assert from "node:assert/strict";
import { summarizeSingleItem, summarizeSingleItemWithDiagnostics } from "../src/lib/summarizer/openaiCompatible.js";
import type { ProviderConfig, RawItem } from "../src/lib/types.js";

const article: RawItem = {
  sourceId: "openai-news",
  sourceName: "OpenAI News",
  sourceCategory: "industry",
  guid: "summary-test-guid",
  canonicalUrl: "https://example.com/article-summary-test",
  sourceUrl: "https://example.com/article-summary-test",
  title: "Fallback article title",
  publishedAt: "2026-04-29T10:00:00.000Z",
  contentText:
    "Fallback article title. The company launched a new model release for developers using AI APIs. The rollout starts in preview, includes migration guidance for existing integrations, and changes the expected deployment work for product teams."
};

const provider: ProviderConfig = {
  baseUrl: "https://example.com",
  apiKey: "test-key",
  model: "test-model"
};

function createChatResponse(content: string | Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({
      choices: [
        {
          message: {
            content: typeof content === "string" ? content : JSON.stringify(content)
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

test("single-article summary repairs invalid JSON into a valid saved summary", async () => {
  const originalFetch = globalThis.fetch;
  let callCount = 0;

  globalThis.fetch = async () => {
    callCount += 1;
    if (callCount === 1) {
      return createChatResponse(
        "Title: New model release\nShort summary: The company launched a new model release for developers using AI APIs.\nLong summary: The rollout starts in preview and includes migration guidance for existing integrations.\nWhy it matters: Teams may need to update existing product workflows.\nTags: industry, platform"
      );
    }

    return createChatResponse({
      title: "New model release for API developers",
      shortSummary: "The company launched a new model release for developers using AI APIs.",
      longSummary:
        "The rollout starts in preview and includes migration guidance for existing integrations. Product teams may need to schedule deployment work before adopting the update broadly.",
      whyItMatters: "The release could create near-term migration work for teams already shipping AI products.",
      tags: ["industry", "platform"]
    });
  };

  try {
    const summary = await summarizeSingleItem(article, provider);
    assert.equal(callCount, 2);
    assert.deepEqual(summary.tags, ["industry", "platform"]);
    assert.doesNotMatch(summary.shortSummary, /^Title:/i);
    assert.match(summary.longSummary, /preview|migration guidance|deployment work/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("single-article summary rewrites low-quality JSON output once", async () => {
  const originalFetch = globalThis.fetch;
  let callCount = 0;

  globalThis.fetch = async () => {
    callCount += 1;
    if (callCount === 1) {
      return createChatResponse({
        title: "Fallback article title",
        shortSummary: "Fallback article title and related update for platform users.",
        longSummary:
          "Fallback article title and related update for platform users. Fallback article title and related update for platform users.",
        whyItMatters: "This matters for AI teams tracking product updates today.",
        tags: ["industry"]
      });
    }

    return createChatResponse({
      title: "Updated model release for API developers",
      shortSummary: "The company launched a new model release for developers using AI APIs.",
      longSummary:
        "The rollout starts in preview and adds migration guidance for existing integrations. Teams adopting the update may need to adjust deployment plans before wider release.",
      whyItMatters: "The update changes near-term integration planning for teams already building on the platform.",
      tags: ["industry"]
    });
  };

  try {
    const summary = await summarizeSingleItem(article, provider);
    assert.equal(callCount, 2);
    assert.deepEqual(summary.tags, ["industry"]);
    assert.doesNotMatch(summary.shortSummary, /^Fallback article title and related update/i);
    assert.match(summary.longSummary, /preview|migration guidance|deployment plans/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("single-article summary falls back after repair and rewrite both fail", async () => {
  const originalFetch = globalThis.fetch;
  let callCount = 0;

  globalThis.fetch = async () => {
    callCount += 1;
    if (callCount === 1) {
      return createChatResponse("not valid json");
    }
    if (callCount === 2) {
      return createChatResponse({
        title: "Fallback article title",
        shortSummary: "By Jane Doe and John Roe for the platform desk update.",
        longSummary:
          "By Jane Doe and John Roe for the platform desk update. By Jane Doe and John Roe for the platform desk update.",
        whyItMatters: "This matters because the article exists and was published.",
        tags: ["industry"]
      });
    }

    return createChatResponse("still not valid json");
  };

  try {
    const summary = await summarizeSingleItem(article, provider);
    const combinedCopy = `${summary.shortSummary} ${summary.longSummary}`;
    assert.equal(callCount, 3);
    assert.ok(summary.tags.includes("fallback"));
    assert.match(combinedCopy, /model release|developers using ai apis/i);
    assert.match(combinedCopy, /preview|migration guidance|deployment work/i);
    assert.doesNotMatch(summary.shortSummary, /^By Jane Doe/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("single-article summary exposes fallback diagnostics without changing compatible API", async () => {
  const diagnosticSummary = await summarizeSingleItemWithDiagnostics(article, null);
  const compatibleSummary = await summarizeSingleItem(article, null);

  assert.equal(diagnosticSummary.diagnostics.source, "fallback");
  assert.equal(diagnosticSummary.diagnostics.fallbackReason, "provider_not_configured");
  assert.ok(diagnosticSummary.tags.includes("fallback"));
  assert.equal("diagnostics" in compatibleSummary, false);
});
