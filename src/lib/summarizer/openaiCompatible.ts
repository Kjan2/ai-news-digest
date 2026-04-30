import { z } from "zod";
import type { RawItem, RuntimeEnv, StoryCluster, SummarizedCluster } from "../types.js";
import {
  extractJsonObject,
  fallbackSummary,
  selectMeaningfulExcerpt,
  selectSupportingExcerpt,
  truncateText
} from "../utils/text.js";

const summarySchema = z.object({
  title: z.string().min(5),
  shortSummary: z.string().min(20),
  longSummary: z.string().min(40),
  whyItMatters: z.string().min(20),
  tags: z.array(z.string().min(1)).max(5)
});

const longSummarySchema = z.object({
  longSummary: z.string().min(40)
});

async function requestSummary(
  env: RuntimeEnv,
  systemPrompt: string,
  userPayload: object
): Promise<SummarizedCluster | null> {
  const payload = {
    model: env.llmModel,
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

  const response = await fetch(`${env.llmBaseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${env.llmApiKey}`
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
  const jsonText = extractJsonObject(text);
  if (!jsonText) {
    return null;
  }

  return summarySchema.parse(JSON.parse(jsonText));
}

async function requestLongSummary(
  env: RuntimeEnv,
  systemPrompt: string,
  userPayload: object
): Promise<string | null> {
  const payload = {
    model: env.llmModel,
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

  const response = await fetch(`${env.llmBaseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${env.llmApiKey}`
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
  const jsonText = extractJsonObject(text);
  if (!jsonText) {
    return null;
  }

  return longSummarySchema.parse(JSON.parse(jsonText)).longSummary;
}

function buildFallback(cluster: StoryCluster): SummarizedCluster {
  const primaryText = cluster.items.map((item) => item.contentText).join(" ");
  const title = truncateText(cluster.title, 120);
  const previewLikeSummary = selectMeaningfulExcerpt(primaryText, cluster.title, 220);
  const supportingDetail = selectSupportingExcerpt(primaryText, cluster.title, previewLikeSummary, 170);
  const distinctDetail =
    supportingDetail && supportingDetail !== previewLikeSummary
      ? supportingDetail
      : fallbackSummary(primaryText, 260);
  const followUpDetail = selectSupportingExcerpt(
    primaryText,
    cluster.title,
    `${previewLikeSummary} ${distinctDetail}`,
    220
  );
  const longSummaryBody =
    followUpDetail &&
    followUpDetail !== distinctDetail &&
    followUpDetail !== previewLikeSummary
      ? `${distinctDetail} ${followUpDetail}`
      : distinctDetail;
  const shortSummary = truncateText(distinctDetail, 220);
  const longSummary = truncateText(longSummaryBody, 500);
  const whyItMatters =
    cluster.category === "research"
      ? "This research item may influence model capabilities, evaluation practice, or open-source implementation work."
      : "This item appears material to the current AI product and platform landscape.";
  return {
    title,
    shortSummary,
    longSummary,
    whyItMatters,
    tags: [cluster.category, "fallback"]
  };
}

export async function summarizeCluster(cluster: StoryCluster, env: RuntimeEnv): Promise<SummarizedCluster> {
  if (!env.llmBaseUrl || !env.llmApiKey || !env.llmModel) {
    return buildFallback(cluster);
  }

  try {
    const summary = await requestSummary(
      env,
      "You summarize AI news clusters. Return strict JSON with keys title, shortSummary, longSummary, whyItMatters, tags. Be neutral, concise, and avoid hype.",
      {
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
      }
    );
    return summary ?? buildFallback(cluster);
  } catch {
    return buildFallback(cluster);
  }
}

export async function summarizeSingleItem(item: RawItem, env: RuntimeEnv): Promise<SummarizedCluster> {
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

  if (!env.llmBaseUrl || !env.llmApiKey || !env.llmModel) {
    return buildFallback(cluster);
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
      env,
      "You summarize individual AI news articles. Return strict JSON with keys title, shortSummary, longSummary, whyItMatters, tags. Be neutral, concise, and avoid hype.",
      articlePayload
    );
    if (summary) {
      return summary;
    }
  } catch {
    // Fall through to the long-summary-only path below.
  }

  const fallback = buildFallback(cluster);

  try {
    const llmLongSummary = await requestLongSummary(
      env,
      "You write expanded summaries for individual AI news articles. Return strict JSON with the single key longSummary. Write 2 to 4 neutral sentences grounded only in the provided article.",
      articlePayload
    );
    if (llmLongSummary) {
      return {
        ...fallback,
        longSummary: llmLongSummary
      };
    }
  } catch {
    // Keep the fallback summary when the LLM long summary request fails.
  }

  return fallback;
}
