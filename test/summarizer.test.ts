import test from "node:test";
import assert from "node:assert/strict";
import { summarizeSingleItem } from "../src/lib/summarizer/openaiCompatible.js";
import type { RawItem, RuntimeEnv } from "../src/lib/types.js";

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
    "Fallback article title. This article explains a new model release and why it matters for AI product teams. It also covers rollout timing, migration concerns, and expected integration work for existing tools."
};

const env: RuntimeEnv = {
  port: 3000,
  appBaseUrl: "http://127.0.0.1:3000",
  digestTimezone: "Europe/Moscow",
  dbPath: "/tmp/test.sqlite",
  dataDir: "/tmp",
  backupDir: "/tmp",
  lockPath: "/tmp/digest.lock",
  digestSize: 8,
  llmBaseUrl: "https://example.com",
  llmApiKey: "test-key",
  llmModel: "test-model",
  telegramBotToken: null,
  telegramChatId: null
};

test("single-article fallback can still use llm longSummary for expand section", async () => {
  const originalFetch = globalThis.fetch;
  let callCount = 0;

  globalThis.fetch = async () => {
    callCount += 1;
    if (callCount === 1) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: "not valid json"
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
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                longSummary:
                  "The article describes a model release, highlights rollout timing, and flags integration work that teams may need to plan for before adopting the update."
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
    const summary = await summarizeSingleItem(article, env);
    assert.equal(callCount, 2);
    assert.ok(summary.tags.includes("fallback"));
    assert.match(summary.shortSummary, /rollout timing|migration concerns|integration work/i);
    assert.match(summary.longSummary, /rollout timing/i);
    assert.doesNotMatch(summary.longSummary, /^OpenAI News published an update/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("single-article fallback longSummary does not prepend the preview excerpt", async () => {
  const fallbackEnv: RuntimeEnv = {
    ...env,
    llmBaseUrl: null,
    llmApiKey: null,
    llmModel: null
  };

  const summary = await summarizeSingleItem(article, fallbackEnv);
  assert.ok(summary.tags.includes("fallback"));
  assert.match(summary.shortSummary, /rollout timing|migration concerns|integration work/i);
  assert.match(summary.longSummary, /rollout timing|migration concerns|integration work/i);
  assert.doesNotMatch(summary.longSummary, /^This article explains a new model release/i);
});
