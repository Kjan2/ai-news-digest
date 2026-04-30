import Parser from "rss-parser";
import { JSDOM, VirtualConsole } from "jsdom";
import { Readability } from "@mozilla/readability";
import type { FeedFetchResult, RawItem, SourceConfig, SourceFetchResult } from "../types.js";
import {
  canonicalizeUrl,
  cleanArticleText,
  looksLikeBoilerplate,
  stripHtml,
  tokenJaccardSimilarity
} from "../utils/text.js";

const parser = new Parser();
const MIN_FEED_TEXT = 180;
const MAX_ITEMS_PER_SOURCE = 12;
const MAX_ARTICLE_EXTRACTIONS_PER_SOURCE = 4;

interface ParsedFeedItem {
  title?: string;
  link?: string;
  guid?: string;
  isoDate?: string;
  pubDate?: string;
  content?: string;
  contentSnippet?: string;
  "content:encoded"?: string;
}

function chooseBestFeedText(item: ParsedFeedItem, title: string): string {
  const candidates = [
    item.contentSnippet ?? "",
    item["content:encoded"] ?? "",
    item.content ?? ""
  ]
    .map((value) => cleanArticleText(stripHtml(value)))
    .filter(Boolean);

  if (candidates.length === 0) {
    return "";
  }

  const ranked = candidates
    .map((candidate) => ({
      candidate,
      score:
        tokenJaccardSimilarity(title, candidate) * 4 +
        Math.min(candidate.length, 500) / 500 +
        ((candidate.match(/[.!?]/g) ?? []).length > 0 ? 0.75 : 0) -
        (looksLikeBoilerplate(candidate, title) ? 3 : 0)
    }))
    .sort((left, right) => right.score - left.score);

  return ranked[0]?.candidate ?? candidates[0];
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: {
      "user-agent": "ai-news-digest/0.1"
    },
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    throw new Error(`Fetch failed for ${url} with ${response.status}`);
  }
  return response.text();
}

async function extractArticleText(url: string): Promise<string> {
  const html = await fetchText(url);
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("error", () => undefined);
  virtualConsole.on("warn", () => undefined);
  virtualConsole.on("info", () => undefined);
  const dom = new JSDOM(html, {
    url,
    virtualConsole
  });
  const article = new Readability(dom.window.document).parse();
  return cleanArticleText(article?.textContent ?? "");
}

function normalizeFeedItem(source: SourceConfig, item: ParsedFeedItem): Omit<RawItem, "contentText"> | null {
  const sourceUrl = item.link?.trim();
  const publishedAt = item.isoDate ?? item.pubDate;
  const title = item.title?.trim();
  if (!sourceUrl || !publishedAt || !title) {
    return null;
  }

  const canonicalUrl = canonicalizeUrl(sourceUrl);
  return {
    sourceId: source.id,
    sourceName: source.name,
    sourceCategory: source.category,
    guid: item.guid?.trim() || canonicalUrl,
    canonicalUrl,
    sourceUrl: canonicalizeUrl(sourceUrl),
    title,
    publishedAt: new Date(publishedAt).toISOString()
  };
}

async function fetchSourceItems(source: SourceConfig): Promise<RawItem[]> {
  const xml = await fetchText(source.feedUrl);
  const feed = await parser.parseString(xml);
  const items: RawItem[] = [];
  let extractionCount = 0;

  for (const feedItem of ((feed.items ?? []) as ParsedFeedItem[]).slice(0, MAX_ITEMS_PER_SOURCE)) {
    const normalized = normalizeFeedItem(source, feedItem);
    if (!normalized) {
      continue;
    }

    const feedText = chooseBestFeedText(feedItem, normalized.title);
    let contentText = feedText;

    if (
      source.extractMode !== "feed-only" &&
      (contentText.length < MIN_FEED_TEXT || looksLikeBoilerplate(contentText, normalized.title)) &&
      extractionCount < MAX_ARTICLE_EXTRACTIONS_PER_SOURCE
    ) {
      try {
        const extractedText = await extractArticleText(normalized.sourceUrl);
        if (!looksLikeBoilerplate(extractedText, normalized.title)) {
          contentText = extractedText;
        } else if (!contentText || looksLikeBoilerplate(contentText, normalized.title)) {
          contentText = extractedText;
        }
        extractionCount += 1;
      } catch {
        // Use feed text fallback when article extraction fails.
      }
    }

    if (!contentText || looksLikeBoilerplate(contentText, normalized.title)) {
      continue;
    }

    items.push({
      ...normalized,
      contentText
    });
  }

  return items;
}

export async function fetchFeedItems(sources: SourceConfig[]): Promise<FeedFetchResult> {
  const enabledSources = sources.filter((source) => source.enabled);
  const settled = await Promise.allSettled(enabledSources.map((source) => fetchSourceItems(source)));
  const items: RawItem[] = [];
  const sourceResults: SourceFetchResult[] = [];

  for (const [index, result] of settled.entries()) {
    const source = enabledSources[index];
    if (!source) {
      continue;
    }

    if (result.status === "fulfilled") {
      items.push(...result.value);
      sourceResults.push({
        sourceId: source.id,
        status: result.value.length > 0 ? "success" : "empty",
        itemCount: result.value.length,
        errorText: null
      });
      continue;
    }

    sourceResults.push({
      sourceId: source.id,
      status: "error",
      itemCount: 0,
      errorText: result.reason instanceof Error ? result.reason.message : "Unknown feed fetch failure"
    });
  }

  return {
    items,
    sourceResults
  };
}
