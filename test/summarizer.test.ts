import test from "node:test";
import assert from "node:assert/strict";
import { summarizeSingleItem, summarizeSingleItemWithDiagnostics, validateProviderConfig } from "../src/lib/summarizer/openaiCompatible.js";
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

function createRawChatResponse(payload: Record<string, unknown>): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "content-type": "application/json"
    }
  });
}

test("single-article summary locally recovers labelled text into a valid saved summary", async () => {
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
    assert.equal(callCount, 1);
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

test("single-article summary accepts complete JSON after adding terminal punctuation", async () => {
  const originalFetch = globalThis.fetch;
  const requestBodies: Array<{ response_format?: { type: string; json_schema?: { strict?: boolean } }; temperature?: number }> = [];

  globalThis.fetch = async (_input, init) => {
    requestBodies.push(JSON.parse(String(init?.body)) as { response_format?: { type: string; json_schema?: { strict?: boolean } }; temperature?: number });
    return createChatResponse({
      title: "Punctuated model release for API teams",
      shortSummary: "The company launched a new model release for developers using AI APIs",
      longSummary:
        "The rollout starts in preview and includes migration guidance for existing integrations. Product teams may need to schedule deployment work before adopting the update broadly",
      whyItMatters: "The release could create near-term migration work for teams already shipping AI products",
      tags: ["industry", "platform"]
    });
  };

  try {
    const summary = await summarizeSingleItem(article, provider);
    assert.equal(requestBodies[0]?.response_format?.type, "json_schema");
    assert.equal(requestBodies[0]?.response_format?.json_schema?.strict, true);
    assert.equal(requestBodies[0]?.temperature, 0);
    assert.match(summary.shortSummary, /\.$/);
    assert.match(summary.longSummary, /\.$/);
    assert.match(summary.whyItMatters, /\.$/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("single-article summary falls back from json_schema to json_object when structured outputs are unsupported", async () => {
  const originalFetch = globalThis.fetch;
  const requestBodies: Array<{ response_format?: { type: string } }> = [];

  globalThis.fetch = async (_input, init) => {
    requestBodies.push(JSON.parse(String(init?.body)) as { response_format?: { type: string } });
    if (requestBodies.length === 1) {
      return new Response("response_format json_object is not supported", { status: 400 });
    }

    return createChatResponse({
      title: "Compatible provider model release",
      shortSummary: "The company launched a new model release for developers using AI APIs.",
      longSummary:
        "The rollout starts in preview and includes migration guidance for existing integrations. Product teams may need to schedule deployment work before adopting the update broadly.",
      whyItMatters: "The release could create near-term migration work for teams already shipping AI products.",
      tags: ["industry", "platform"]
    });
  };

  try {
    const summary = await summarizeSingleItemWithDiagnostics(article, provider);
    assert.equal(requestBodies.length, 2);
    assert.equal(requestBodies[0]?.response_format?.type, "json_schema");
    assert.equal(requestBodies[1]?.response_format?.type, "json_object");
    assert.equal(summary.diagnostics.source, "model");
    assert.equal(summary.diagnostics.attempts?.[0]?.responseFormatKind, "json_object");
    assert.equal(summary.title, "Compatible provider model release");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("single-article summary retries response_format in json_schema json_object none order", async () => {
  const originalFetch = globalThis.fetch;
  const requestBodies: Array<{ response_format?: { type: string }; temperature?: number }> = [];

  globalThis.fetch = async (_input, init) => {
    requestBodies.push(JSON.parse(String(init?.body)) as { response_format?: { type: string }; temperature?: number });
    if (requestBodies.length <= 2) {
      return new Response("response_format is not supported", { status: 400 });
    }

    return createChatResponse({
      title: "No response format model release",
      shortSummary: "The company launched a new model release for developers using AI APIs.",
      longSummary:
        "The rollout starts in preview and includes migration guidance for existing integrations. Product teams may need to schedule deployment work before adopting the update broadly.",
      whyItMatters: "The release could create near-term migration work for teams already shipping AI products.",
      tags: ["industry", "platform"]
    });
  };

  try {
    const summary = await summarizeSingleItemWithDiagnostics(article, provider);
    assert.deepEqual(requestBodies.map((body) => body.response_format?.type ?? "none"), ["json_schema", "json_object", "none"]);
    assert.ok(requestBodies.every((body) => body.temperature === 0));
    assert.equal(summary.diagnostics.source, "model");
    assert.equal(summary.diagnostics.attempts?.[0]?.responseFormatKind, "none");
    assert.equal(summary.diagnostics.attempts?.[0]?.retriedWithoutResponseFormat, true);
    assert.equal(summary.title, "No response format model release");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("OpenRouter model with response_format uses JSON mode", async () => {
  const originalFetch = globalThis.fetch;
  const openRouterProvider: ProviderConfig = {
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: "openrouter-key-json-mode",
    model: "openai/gpt-json"
  };
  const chatRequestBodies: Array<{ response_format?: { type: string }; temperature?: number; messages?: Array<{ content?: string }> }> = [];

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "https://openrouter.ai/api/v1/models") {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "openai/gpt-json",
              supported_parameters: ["response_format", "temperature"],
              architecture: {
                output_modalities: ["text"]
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

    chatRequestBodies.push(JSON.parse(String(init?.body)) as { response_format?: { type: string }; temperature?: number; messages?: Array<{ content?: string }> });
    return createChatResponse({
      title: "Structured OpenRouter model release",
      shortSummary: "The company launched a new model release for developers using AI APIs.",
      longSummary:
        "The rollout starts in preview and includes migration guidance for existing integrations. Product teams may need to schedule deployment work before adopting the update broadly.",
      whyItMatters: "The release could create near-term migration work for teams already shipping AI products.",
      tags: ["industry", "platform"]
    });
  };

  try {
    const summary = await summarizeSingleItemWithDiagnostics(article, openRouterProvider);
    assert.equal(chatRequestBodies.length, 1);
    assert.equal(chatRequestBodies[0]?.response_format?.type, "json_schema");
    assert.equal(chatRequestBodies[0]?.temperature, 0);
    assert.equal(summary.diagnostics.source, "model");
    assert.equal(summary.diagnostics.attempts?.[0]?.modelCapability, "json_mode");
    assert.equal(summary.diagnostics.attempts?.[0]?.responseFormatKind, "json_schema");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("OpenRouter text model without response_format uses best-effort JSON prompts", async () => {
  const originalFetch = globalThis.fetch;
  const openRouterProvider: ProviderConfig = {
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: "openrouter-key-best-effort",
    model: "tencent/hy3-preview:free"
  };
  const chatRequestBodies: Array<{
    response_format?: { type: string };
    temperature?: number;
    messages?: Array<{ content?: string }>;
  }> = [];

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "https://openrouter.ai/api/v1/models") {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "tencent/hy3-preview:free",
              supported_parameters: ["temperature", "max_tokens"],
              architecture: {
                output_modalities: ["text"]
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

    chatRequestBodies.push(JSON.parse(String(init?.body)) as {
      response_format?: { type: string };
      temperature?: number;
      messages?: Array<{ content?: string }>;
    });
    return createChatResponse({
      title: "Best-effort OpenRouter model release",
      shortSummary: "The company launched a new model release for developers using AI APIs.",
      longSummary:
        "The rollout starts in preview and includes migration guidance for existing integrations. Product teams may need to schedule deployment work before adopting the update broadly.",
      whyItMatters: "The release could create near-term migration work for teams already shipping AI products.",
      tags: ["industry", "platform"]
    });
  };

  try {
    const summary = await summarizeSingleItemWithDiagnostics(article, openRouterProvider);
    assert.equal(chatRequestBodies.length, 1);
    assert.equal(chatRequestBodies[0]?.response_format, undefined);
    assert.equal(chatRequestBodies[0]?.temperature, 0);
    assert.match(chatRequestBodies[0]?.messages?.[0]?.content ?? "", /Return only valid JSON matching this exact template/);
    assert.equal(summary.diagnostics.source, "model");
    assert.equal(summary.diagnostics.attempts?.[0]?.modelCapability, "best_effort_json");
    assert.match(summary.diagnostics.attempts?.[0]?.modelCapabilityReason ?? "", /response_format/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("best-effort OpenRouter coerces alias fields and comma-separated tags", async () => {
  const originalFetch = globalThis.fetch;
  const openRouterProvider: ProviderConfig = {
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: "openrouter-key-alias-coercion",
    model: "tencent/hy3-preview:free"
  };
  let chatCallCount = 0;

  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url === "https://openrouter.ai/api/v1/models") {
      return createRawChatResponse({
        data: [
          {
            id: "tencent/hy3-preview:free",
            supported_parameters: ["temperature"],
            architecture: {
              output_modalities: ["text"]
            }
          }
        ]
      });
    }

    chatCallCount += 1;
    return createChatResponse({
      title: "Alias OpenRouter model release",
      summary: "The company launched a new model release for developers using AI APIs.",
      details:
        "The rollout starts in preview and includes migration guidance for existing integrations. Product teams may need to schedule deployment work before adopting the update broadly.",
      impact: "The release could create near-term migration work for teams already shipping AI products.",
      tags: "Industry, Platform, industry"
    });
  };

  try {
    const summary = await summarizeSingleItemWithDiagnostics(article, openRouterProvider);
    assert.equal(chatCallCount, 1);
    assert.equal(summary.diagnostics.source, "model");
    assert.equal(summary.diagnostics.attempts?.[0]?.recoveryKind, "local_shape_coercion");
    assert.equal(summary.shortSummary, "The company launched a new model release for developers using AI APIs.");
    assert.deepEqual(summary.tags, ["industry", "platform"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("best-effort OpenRouter fills too-short fields from source content", async () => {
  const originalFetch = globalThis.fetch;
  const openRouterProvider: ProviderConfig = {
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: "openrouter-key-legacy-text",
    model: "tencent/hy3-preview:free"
  };
  let chatCallCount = 0;

  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url === "https://openrouter.ai/api/v1/models") {
      return createRawChatResponse({
        data: [
          {
            id: "tencent/hy3-preview:free",
            supported_parameters: ["temperature", "max_tokens"],
            architecture: {
              output_modalities: ["text"]
            }
          }
        ]
      });
    }

    chatCallCount += 1;
    if (chatCallCount === 1) {
      return createChatResponse({
        title: "Bad",
        shortSummary: "Too short.",
        longSummary: "Too short.",
        whyItMatters: "Too short.",
        tags: ["industry"]
      });
    }

    return createRawChatResponse({
      choices: [
        {
          text: JSON.stringify({
            title: "Best-effort rewrite model release",
            shortSummary: "The company launched a new model release for developers using AI APIs.",
            longSummary:
              "The rollout starts in preview and includes migration guidance for existing integrations. Product teams may need to schedule deployment work before adopting the update broadly.",
            whyItMatters: "The release could create near-term migration work for teams already shipping AI products.",
            tags: ["industry", "platform"]
          })
        }
      ]
    });
  };

  try {
    const summary = await summarizeSingleItemWithDiagnostics(article, openRouterProvider);
    assert.equal(summary.diagnostics.source, "model");
    assert.equal(summary.diagnostics.attempts?.[0]?.modelCapability, "best_effort_json");
    assert.equal(summary.diagnostics.attempts?.[0]?.recoveryKind, "local_shape_coercion");
    assert.equal(chatCallCount, 1);
    assert.match(`${summary.shortSummary} ${summary.longSummary}`, /model release|developers using AI APIs/i);
    assert.match(`${summary.shortSummary} ${summary.longSummary}`, /preview|migration guidance|deployment work/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("locally coerced quality failures skip repair and go straight to rewrite", async () => {
  const originalFetch = globalThis.fetch;
  let callCount = 0;
  const requestBodies: Array<{ temperature?: number; messages?: Array<{ content?: string }> }> = [];

  globalThis.fetch = async (_input, init) => {
    callCount += 1;
    const request = JSON.parse(String(init?.body)) as { temperature?: number; messages?: Array<{ content?: string }> };
    requestBodies.push(request);

    if (callCount === 1) {
      return createChatResponse({
        title: "Fallback article title",
        summary: "By Jane Doe and John Roe for the platform desk update.",
        details:
          "By Jane Doe and John Roe for the platform desk update. By Jane Doe and John Roe for the platform desk update.",
        impact: "This matters for AI teams tracking product updates today.",
        tags: "industry"
      });
    }

    assert.match(request.messages?.[0]?.content ?? "", /Rewrite the article summary from scratch/);
    assert.match(request.messages?.[1]?.content ?? "", /"qualityIssues"/);
    assert.doesNotMatch(request.messages?.[1]?.content ?? "", /"malformedResponse"/);
    return createChatResponse({
      title: "Rewritten model release for API developers",
      shortSummary: "The company launched a new model release for developers using AI APIs.",
      longSummary:
        "The rollout starts in preview and includes migration guidance for existing integrations. Product teams may need to schedule deployment work before adopting the update broadly.",
      whyItMatters: "The release could create near-term migration work for teams already shipping AI products.",
      tags: ["industry", "platform"]
    });
  };

  try {
    const summary = await summarizeSingleItemWithDiagnostics(article, provider);
    assert.equal(callCount, 2);
    assert.ok(requestBodies.every((request) => request.temperature === 0));
    assert.equal(summary.diagnostics.source, "model");
    assert.equal(summary.diagnostics.attempts?.[0]?.recoveryKind, "local_shape_coercion");
    assert.equal(summary.diagnostics.attempts?.[0]?.qualityIssues?.includes("contains an author byline or author-list opening"), true);
    assert.equal(summary.diagnostics.attempts?.[1]?.stage, "rewrite");
    assert.equal(summary.title, "Rewritten model release for API developers");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("provider error object with HTTP 200 is diagnosed as provider payload failure", async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () =>
    createRawChatResponse({
      error: {
        code: "upstream_no_content",
        message: "The upstream provider returned no content."
      }
    });

  try {
    const summary = await summarizeSingleItemWithDiagnostics(article, provider);
    assert.equal(summary.diagnostics.source, "fallback");
    assert.equal(summary.diagnostics.fallbackReason, "provider_request_failed");
    assert.equal(summary.diagnostics.attempts?.[0]?.providerFailureKind, "provider_error_payload");
    assert.equal(summary.diagnostics.attempts?.[0]?.providerErrorCode, "upstream_no_content");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("OpenRouter metadata lookup failure preserves response_format retry behavior", async () => {
  const originalFetch = globalThis.fetch;
  const openRouterProvider: ProviderConfig = {
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: "openrouter-key-metadata-failure",
    model: "unknown-capability-model"
  };
  const chatRequestBodies: Array<{ response_format?: { type: string } }> = [];

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "https://openrouter.ai/api/v1/models") {
      return new Response("temporary metadata outage", { status: 503 });
    }

    chatRequestBodies.push(JSON.parse(String(init?.body)) as { response_format?: { type: string } });
    if (chatRequestBodies.length === 1) {
      return new Response("response_format json_object is not supported", { status: 400 });
    }

    return createChatResponse({
      title: "Fallback metadata OpenRouter model release",
      shortSummary: "The company launched a new model release for developers using AI APIs.",
      longSummary:
        "The rollout starts in preview and includes migration guidance for existing integrations. Product teams may need to schedule deployment work before adopting the update broadly.",
      whyItMatters: "The release could create near-term migration work for teams already shipping AI products.",
      tags: ["industry", "platform"]
    });
  };

  try {
    const summary = await summarizeSingleItemWithDiagnostics(article, openRouterProvider);
    assert.equal(chatRequestBodies.length, 2);
    assert.equal(chatRequestBodies[0]?.response_format?.type, "json_schema");
    assert.equal(chatRequestBodies[1]?.response_format?.type, "json_object");
    assert.equal(summary.diagnostics.source, "model");
    assert.equal(summary.diagnostics.attempts?.[0]?.modelCapability, "unknown");
    assert.equal(summary.diagnostics.attempts?.[0]?.responseFormatKind, "json_object");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("OpenRouter provider validation rejects missing or non-text models clearly", async () => {
  const originalFetch = globalThis.fetch;
  const openRouterProvider: ProviderConfig = {
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: "openrouter-key-invalid-model",
    model: "image-only/model"
  };

  globalThis.fetch = async (input) => {
    assert.equal(String(input), "https://openrouter.ai/api/v1/models");
    return new Response(
      JSON.stringify({
        data: [
          {
            id: "image-only/model",
            supported_parameters: ["temperature"],
            architecture: {
              output_modalities: ["image"]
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
    await assert.rejects(
      validateProviderConfig(openRouterProvider),
      /text output/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("single-article summary classifies HTTP failures as provider_request_failed", async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        error: {
          code: "rate_limit_exceeded",
          message: "Too many requests"
        }
      }),
      {
        status: 429,
        headers: {
          "content-type": "application/json",
          "retry-after": "0"
        }
      }
    );

  try {
    const summary = await summarizeSingleItemWithDiagnostics(article, provider);
    assert.equal(summary.diagnostics.source, "fallback");
    assert.equal(summary.diagnostics.fallbackReason, "provider_request_failed");
    assert.equal(summary.diagnostics.attempts?.[0]?.providerFailureKind, "http_error");
    assert.equal(summary.diagnostics.attempts?.[0]?.httpStatus, 429);
    assert.equal(summary.diagnostics.attempts?.[0]?.providerErrorCode, "rate_limit_exceeded");
    assert.equal(summary.diagnostics.attempts?.[0]?.rateLimitRetryCount, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("single-article summary retries rate-limited requests before falling back", async () => {
  const originalFetch = globalThis.fetch;
  let callCount = 0;

  globalThis.fetch = async () => {
    callCount += 1;
    if (callCount <= 2) {
      return new Response(
        JSON.stringify({
          error: {
            code: "rate_limit_exceeded",
            message: "Too many requests"
          }
        }),
        {
          status: 429,
          headers: {
            "content-type": "application/json",
            "retry-after": "0"
          }
        }
      );
    }

    return createChatResponse({
      title: "Retried model release for API developers",
      shortSummary: "The company launched a new model release for developers using AI APIs.",
      longSummary:
        "The rollout starts in preview and includes migration guidance for existing integrations. Product teams may need to schedule deployment work before adopting the update broadly.",
      whyItMatters: "The release could create near-term migration work for teams already shipping AI products.",
      tags: ["industry", "platform"]
    });
  };

  try {
    const summary = await summarizeSingleItemWithDiagnostics(article, provider);
    assert.equal(callCount, 3);
    assert.equal(summary.diagnostics.source, "model");
    assert.equal(summary.diagnostics.attempts?.[0]?.rateLimitRetryCount, 2);
    assert.equal(summary.title, "Retried model release for API developers");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("single-article summary records rejected quality issues in diagnostics", async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () =>
    createChatResponse({
      title: "Fallback article title",
      shortSummary: "By Jane Doe and John Roe for the platform desk update.",
      longSummary:
        "By Jane Doe and John Roe for the platform desk update. By Jane Doe and John Roe for the platform desk update.",
      whyItMatters: "This matters for AI teams tracking product updates today.",
      tags: ["industry"]
    });

  try {
    const summary = await summarizeSingleItemWithDiagnostics(article, provider);
    const issues = summary.diagnostics.attempts?.flatMap((attempt) => attempt.qualityIssues ?? []) ?? [];
    assert.equal(summary.diagnostics.source, "fallback");
    assert.equal(summary.diagnostics.fallbackReason, "model_output_rejected");
    assert.ok(issues.includes("contains an author byline or author-list opening"));
    assert.ok(issues.includes("repeats sentences across the summary fields"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("single-article summary falls back after repair and rewrite both fail", async () => {
  const originalFetch = globalThis.fetch;
  let callCount = 0;
  const requestBodies: Array<{ temperature?: number; messages?: Array<{ content?: string }> }> = [];

  globalThis.fetch = async (_input, init) => {
    callCount += 1;
    requestBodies.push(JSON.parse(String(init?.body)) as { temperature?: number; messages?: Array<{ content?: string }> });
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
    assert.ok(requestBodies.every((request) => request.temperature === 0));
    assert.match(requestBodies[1]?.messages?.[0]?.content ?? "", /Repair malformed summarizer output/);
    assert.match(requestBodies[2]?.messages?.[0]?.content ?? "", /Rewrite the article summary from scratch/);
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
