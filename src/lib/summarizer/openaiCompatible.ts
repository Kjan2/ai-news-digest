import { z } from "zod";
import type { ProviderConfig, RawItem, StoryCluster, SummarizedCluster, SummarizedClusterResult } from "../types.js";
import {
  buildFallbackSummaryParts,
  buildFallbackWhyItMatters,
  cleanArticleText,
  containsArtifactDebris,
  extractJsonObject,
  hasRepeatedSentences,
  isLowSignalFragment,
  looksLikeAuthorListOpening,
  splitIntoSentences,
  tokenJaccardSimilarity,
  truncateText
} from "../utils/text.js";

const summarySchema = z.object({
  title: z.string().min(5),
  shortSummary: z.string().min(20),
  longSummary: z.string().min(40),
  whyItMatters: z.string().min(20),
  tags: z.array(z.string().min(1)).max(5)
});

const CLUSTER_SYSTEM_PROMPT = [
  "You summarize clusters of AI news coverage for a digest.",
  "Return strict JSON only with keys title, shortSummary, longSummary, whyItMatters, tags.",
  "Write neutral analyst-style copy grounded only in the payload.",
  "shortSummary: 1 to 2 sentences that lead with what happened.",
  "longSummary: 2 to 3 sentences with at least one concrete supporting or operational detail such as rollout timing, pricing, benchmarks, availability, partner scope, model specs, or deployment implications.",
  "whyItMatters: 1 sentence on practical implications for operators, builders, or researchers.",
  "Avoid author lists, quotes, HTML artifacts, navigation text, title restatements, and ellipsis-heavy fragments.",
  "Do not mention missing information or speculate beyond the payload."
].join(" ");

const CLUSTER_REWRITE_PROMPT = [
  "Rewrite the digest summary from scratch.",
  "Return strict JSON only with keys title, shortSummary, longSummary, whyItMatters, tags.",
  "Use a neutral analyst voice.",
  "Lead with the news event, then add one concrete supporting detail from the payload.",
  "Do not copy bylines, raw excerpts, quotes, HTML entities, or repeated sentences.",
  "The shortSummary and longSummary must not repeat the same sentence."
].join(" ");

const SINGLE_ITEM_SYSTEM_PROMPT = [
  "You summarize individual AI news articles for a digest.",
  "Return strict JSON only with keys title, shortSummary, longSummary, whyItMatters, tags.",
  "Write neutral analyst-style copy grounded only in the payload.",
  "shortSummary: 1 to 2 sentences that lead with what happened.",
  "longSummary: 2 to 3 sentences with at least one concrete supporting or operational detail such as rollout timing, migration work, availability, pricing, benchmarks, or deployment notes.",
  "whyItMatters: 1 sentence on the practical implication.",
  "Avoid author lists, quotes, HTML artifacts, navigation text, title restatements, and ellipsis-heavy fragments.",
  "Do not speculate or add outside facts."
].join(" ");

const SINGLE_ITEM_REWRITE_PROMPT = [
  "Rewrite the article summary from scratch.",
  "Return strict JSON only with keys title, shortSummary, longSummary, whyItMatters, tags.",
  "Use a neutral analyst voice.",
  "Lead with the actual event, then add one concrete operational detail from the payload.",
  "Do not copy bylines, excerpt fragments, HTML entities, or duplicated sentences.",
  "The shortSummary and longSummary must not repeat the same sentence."
].join(" ");

const REPAIR_SYSTEM_PROMPT = [
  "Repair malformed summarizer output into strict JSON only.",
  "Return an object with keys title, shortSummary, longSummary, whyItMatters, tags.",
  "Use the raw response as the primary source and the request payload only to clarify structure when needed.",
  "Keep the meaning neutral and grounded.",
  "Do not add new facts, author lists, quotes, HTML artifacts, or repeated sentences."
].join(" ");

type SummaryParseStatus = "valid" | "invalid_json" | "invalid_shape";

interface SummaryParseResult {
  status: SummaryParseStatus;
  summary: SummarizedCluster | null;
}

interface SummaryRequestConfig {
  payload: object;
  systemPrompt: string;
  rewritePrompt: string;
  contextTitle: string;
}

function normalizeSummary(summary: SummarizedCluster): SummarizedCluster {
  const normalizedTags = [...new Set(
    summary.tags
      .map((tag) => cleanArticleText(tag).toLowerCase())
      .filter(Boolean)
  )].slice(0, 5);

  return {
    title: truncateText(cleanArticleText(summary.title), 160),
    shortSummary: truncateText(cleanArticleText(summary.shortSummary), 260),
    longSummary: truncateText(cleanArticleText(summary.longSummary), 560),
    whyItMatters: truncateText(cleanArticleText(summary.whyItMatters), 240),
    tags: normalizedTags
  };
}

function parseSummaryText(value: string): SummaryParseResult {
  const jsonText = extractJsonObject(value);
  if (!jsonText) {
    return {
      status: "invalid_json",
      summary: null
    };
  }

  try {
    const parsed = JSON.parse(jsonText) as unknown;
    const result = summarySchema.safeParse(parsed);
    if (!result.success) {
      return {
        status: "invalid_shape",
        summary: null
      };
    }

    const normalized = normalizeSummary(result.data);
    const normalizedResult = summarySchema.safeParse(normalized);
    return {
      status: normalizedResult.success ? "valid" : "invalid_shape",
      summary: normalizedResult.success ? normalizedResult.data : null
    };
  } catch {
    return {
      status: "invalid_json",
      summary: null
    };
  }
}

async function requestCompletion(
  provider: ProviderConfig,
  systemPrompt: string,
  userPayload: object
): Promise<string | null> {
  const payload = {
    model: provider.model,
    temperature: 0.2,
    messages: [
      {
        role: "system",
        content: systemPrompt
      },
      {
        role: "user",
        content: JSON.stringify(userPayload)
      }
    ]
  };

  const response = await fetch(`${provider.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${provider.apiKey}`
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45000)
  });

  if (!response.ok) {
    return null;
  }

  const raw = await response.json() as {
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
  };
  const content = raw.choices?.[0]?.message?.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((part) => part.text ?? "").join("")
        : "";
  return text.trim() || null;
}

function looksLikeTruncatedFragment(value: string): boolean {
  const clean = cleanArticleText(value);
  if (!clean) {
    return true;
  }
  if (/(?:\.\.\.|…)$/.test(clean)) {
    return true;
  }
  if (!/[.!?]$/.test(clean) && clean.length < 140) {
    return true;
  }
  return false;
}

function repeatsAcrossSummaryFields(summary: SummarizedCluster): boolean {
  const shortSentences = new Set(
    splitIntoSentences(summary.shortSummary)
      .map((sentence) => cleanArticleText(sentence).toLowerCase())
      .filter((sentence) => sentence.length >= 24)
  );
  for (const sentence of splitIntoSentences(summary.longSummary)) {
    const normalized = cleanArticleText(sentence).toLowerCase();
    if (normalized.length >= 24 && shortSentences.has(normalized)) {
      return true;
    }
  }
  return false;
}

function detectSummaryQualityIssues(summary: SummarizedCluster, contextTitle: string): string[] {
  const issues: string[] = [];
  const summaryFields = [summary.shortSummary, summary.longSummary, summary.whyItMatters];

  if (summaryFields.some((field) => looksLikeAuthorListOpening(field))) {
    issues.push("contains an author byline or author-list opening");
  }
  if ([summary.title, ...summaryFields].some((field) => containsArtifactDebris(field))) {
    issues.push("contains HTML entities, markup debris, or ellipsis-heavy fragments");
  }
  if (hasRepeatedSentences(summary.longSummary) || repeatsAcrossSummaryFields(summary)) {
    issues.push("repeats sentences across the summary fields");
  }
  if (tokenJaccardSimilarity(contextTitle, summary.shortSummary) > 0.88) {
    issues.push("restates the title instead of summarizing the news");
  }
  if (looksLikeTruncatedFragment(summary.shortSummary) || looksLikeTruncatedFragment(summary.longSummary)) {
    issues.push("looks like a truncated excerpt fragment");
  }
  if (isLowSignalFragment(summary.shortSummary, contextTitle)) {
    issues.push("does not provide a concrete lead sentence");
  }

  return [...new Set(issues)];
}

async function rewriteSummary(
  provider: ProviderConfig,
  config: SummaryRequestConfig,
  qualityIssues: string[]
): Promise<SummarizedCluster | null> {
  const rewrittenText = await requestCompletion(provider, config.rewritePrompt, {
    request: config.payload,
    qualityIssues
  });
  if (!rewrittenText) {
    return null;
  }

  const parsed = parseSummaryText(rewrittenText);
  if (!parsed.summary) {
    return null;
  }

  return detectSummaryQualityIssues(parsed.summary, config.contextTitle).length === 0
    ? parsed.summary
    : null;
}

async function requestSummary(
  provider: ProviderConfig,
  config: SummaryRequestConfig
): Promise<SummarizedCluster | null> {
  const initialText = await requestCompletion(provider, config.systemPrompt, config.payload);
  if (!initialText) {
    return null;
  }

  const initial = parseSummaryText(initialText);
  if (initial.summary) {
    const issues = detectSummaryQualityIssues(initial.summary, config.contextTitle);
    if (issues.length === 0) {
      return initial.summary;
    }
    return rewriteSummary(provider, config, issues);
  }

  let repairIssues = ["original response was malformed JSON"];
  if (initial.status === "invalid_json") {
    const repairedText = await requestCompletion(provider, REPAIR_SYSTEM_PROMPT, {
      request: config.payload,
      malformedResponse: truncateText(initialText, 6000)
    });

    if (repairedText) {
      const repaired = parseSummaryText(repairedText);
      if (repaired.summary) {
        const issues = detectSummaryQualityIssues(repaired.summary, config.contextTitle);
        if (issues.length === 0) {
          return repaired.summary;
        }
        repairIssues = issues;
      }
    }
  }

  return rewriteSummary(provider, config, repairIssues);
}

function buildFallback(cluster: StoryCluster, fallbackReason: string): SummarizedClusterResult {
  const primaryText = cluster.items.map((item) => item.contentText).join(" ");
  const title = truncateText(cluster.title, 120);
  const { shortSummary, longSummary } = buildFallbackSummaryParts(primaryText, cluster.title, 220, 500);
  const whyItMatters = buildFallbackWhyItMatters(cluster.category, primaryText);
  return {
    title,
    shortSummary,
    longSummary,
    whyItMatters,
    tags: [cluster.category, "fallback"],
    diagnostics: {
      source: "fallback",
      fallbackReason
    }
  };
}

function withModelDiagnostics(summary: SummarizedCluster): SummarizedClusterResult {
  return {
    ...summary,
    diagnostics: {
      source: "model",
      fallbackReason: null
    }
  };
}

export async function summarizeClusterWithDiagnostics(
  cluster: StoryCluster,
  provider: ProviderConfig | null
): Promise<SummarizedClusterResult> {
  if (!provider) {
    return buildFallback(cluster, "provider_not_configured");
  }

  try {
    const clusterPayload = {
      clusterTitle: cluster.title,
      category: cluster.category,
      sourceLinks: cluster.sourceLinks,
      articles: cluster.items.map((item) => ({
        title: item.title,
        publishedAt: item.publishedAt,
        sourceName: item.sourceName,
        canonicalUrl: item.canonicalUrl,
        excerpt: truncateText(item.contentText, 800)
      }))
    };
    const summary = await requestSummary(
      provider,
      {
        payload: clusterPayload,
        systemPrompt: CLUSTER_SYSTEM_PROMPT,
        rewritePrompt: CLUSTER_REWRITE_PROMPT,
        contextTitle: cluster.title
      }
    );
    return summary ? withModelDiagnostics(summary) : buildFallback(cluster, "model_output_rejected");
  } catch {
    return buildFallback(cluster, "provider_request_failed");
  }
}

export async function summarizeCluster(cluster: StoryCluster, provider: ProviderConfig | null): Promise<SummarizedCluster> {
  const { diagnostics: _diagnostics, ...summary } = await summarizeClusterWithDiagnostics(cluster, provider);
  return summary;
}

export async function summarizeSingleItemWithDiagnostics(
  item: RawItem,
  provider: ProviderConfig | null
): Promise<SummarizedClusterResult> {
  const cluster = {
    key: item.canonicalUrl,
    title: item.title,
    canonicalUrl: item.canonicalUrl,
    category: item.sourceCategory,
    score: 0,
    publishedAt: item.publishedAt,
    items: [item],
    sourceLinks: [
      {
        sourceId: item.sourceId,
        sourceName: item.sourceName,
        url: item.sourceUrl
      }
    ]
  } satisfies StoryCluster;

  if (!provider) {
    return buildFallback(cluster, "provider_not_configured");
  }

  const articlePayload = {
    article: {
      title: item.title,
      category: item.sourceCategory,
      publishedAt: item.publishedAt,
      sourceName: item.sourceName,
      canonicalUrl: item.canonicalUrl,
      sourceUrl: item.sourceUrl,
      excerpt: truncateText(item.contentText, 1200)
    }
  };

  try {
    const summary = await requestSummary(
      provider,
      {
        payload: articlePayload,
        systemPrompt: SINGLE_ITEM_SYSTEM_PROMPT,
        rewritePrompt: SINGLE_ITEM_REWRITE_PROMPT,
        contextTitle: item.title
      }
    );
    if (summary) {
      return withModelDiagnostics(summary);
    }
  } catch {
    // Keep the fallback summary when the provider request or recovery flow fails.
    return buildFallback(cluster, "provider_request_failed");
  }

  return buildFallback(cluster, "model_output_rejected");
}

export async function summarizeSingleItem(item: RawItem, provider: ProviderConfig | null): Promise<SummarizedCluster> {
  const { diagnostics: _diagnostics, ...summary } = await summarizeSingleItemWithDiagnostics(item, provider);
  return summary;
}

export async function validateProviderConfig(provider: ProviderConfig): Promise<void> {
  const response = await fetch(`${provider.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${provider.apiKey}`
    },
    body: JSON.stringify({
      model: provider.model,
      temperature: 0,
      max_tokens: 1,
      messages: [
        {
          role: "user",
          content: "Reply with ok."
        }
      ]
    }),
    signal: AbortSignal.timeout(20000)
  });

  if (!response.ok) {
    const message = await response.text().catch(() => "");
    throw new Error(message.trim() || `Provider validation failed with status ${response.status}.`);
  }

  const payload = await response.json().catch(() => null) as
    | { choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }> }
    | null;
  if (!payload?.choices?.length) {
    throw new Error("Provider validation succeeded but returned an unexpected response shape.");
  }
}
