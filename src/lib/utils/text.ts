import crypto from "node:crypto";
import type { SourceCategory } from "../types.js";

const BOILERPLATE_PATTERNS = [
  /^back to\b/i,
  /^menu\b/i,
  /^overview\b/i,
  /\btable of contents\b/i,
  /\bprivacy policy\b/i,
  /\bcookie(s)?\b/i,
  /\bsubscribe\b/i,
  /\bsign in\b/i,
  /\blog in\b/i,
  /\bskip to content\b/i
];

const HTML_ENTITY_MAP: Record<string, string> = {
  amp: "&",
  apos: "'",
  gt: ">",
  hellip: "...",
  lt: "<",
  mdash: "-",
  nbsp: " ",
  ndash: "-",
  quot: "\"",
  rdquo: "\"",
  ldquo: "\"",
  rsquo: "'",
  lsquo: "'"
};

const CONCRETE_DETAIL_PATTERN =
  /\b(?:api|sdk|pricing|price|cost|credits|benchmark|evaluation|dataset|rollout|migration|integration|availability|preview|enterprise|partner|inference|training|latency|deployment|open[- ]source|weights|github|safety|compliance|regulat(?:ion|ory)|chip|gpu|datacenter|funding|revenue|customers?|performance|accuracy|context window)\b/i;

const ACTION_VERB_PATTERN =
  /\b(?:announce[ds]?|launch(?:ed|es)?|release[ds]?|introduce[ds]?|add(?:ed|s)?|update[ds]?|expand(?:ed|s)?|open(?:ed|s)?|ship(?:ped|s)?|build(?:s|ing)?|show(?:s|ed)?|report(?:s|ed)?|publish(?:ed|es)?|describe[ds]?|detail(?:ed|s)?|roll(?:ed)? out|partner(?:ed|s)?|deploy(?:ed|s)?|test(?:ed|s)?|study|studies|find(?:s|ings)?|improve[ds]?|benchmark(?:ed|s)?)\b/i;

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    const lowerEntity = entity.toLowerCase();
    if (lowerEntity in HTML_ENTITY_MAP) {
      return HTML_ENTITY_MAP[lowerEntity] ?? match;
    }

    if (lowerEntity.startsWith("#x")) {
      const codePoint = Number.parseInt(lowerEntity.slice(2), 16);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
    }

    if (lowerEntity.startsWith("#")) {
      const codePoint = Number.parseInt(lowerEntity.slice(1), 10);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
    }

    return match;
  });
}

export function stripHtml(value: string): string {
  return decodeHtmlEntities(value)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function cleanArticleText(value: string): string {
  return stripHtml(value)
    .replace(/^arxiv:\d{4}\.\d+(?:v\d+)?\s+announce type:\s*\w+\s+abstract:\s*/i, "")
    .replace(/^abstract:\s*/i, "")
    .replace(/\s+\|\s+/g, ". ")
    .replace(/\s+[•·]\s+/g, ". ")
    .replace(/([a-z)])([A-Z][a-z])/g, "$1. $2")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function canonicalizeUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    url.hash = "";
    const ignoredParams = [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "ref",
      "ref_src"
    ];
    for (const key of [...url.searchParams.keys()]) {
      if (ignoredParams.includes(key)) {
        url.searchParams.delete(key);
      }
    }
    if ((url.protocol === "https:" && url.port === "443") || (url.protocol === "http:" && url.port === "80")) {
      url.port = "";
    }
    return url.toString();
  } catch {
    return rawUrl.trim();
  }
}

export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenJaccardSimilarity(left: string, right: string): number {
  const leftTokens = new Set(normalizeTitle(left).split(" ").filter(Boolean));
  const rightTokens = new Set(normalizeTitle(right).split(" ").filter(Boolean));
  if (leftTokens.size === 0 || rightTokens.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const token of leftTokens) {
    if (rightTokens.has(token)) {
      intersection += 1;
    }
  }
  const union = new Set([...leftTokens, ...rightTokens]).size;
  return intersection / union;
}

export function hashContent(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function truncateText(value: string, length: number): string {
  if (value.length <= length) {
    return value;
  }
  return `${value.slice(0, Math.max(0, length - 1)).trimEnd()}…`;
}

export function truncateAtSentenceBoundary(value: string, length: number): string {
  const clean = cleanArticleText(value);
  if (clean.length <= length) {
    return clean;
  }

  const limit = Math.max(0, length - 1);
  const head = clean.slice(0, limit).trimEnd();
  const boundary = Math.max(
    head.lastIndexOf("."),
    head.lastIndexOf("!"),
    head.lastIndexOf("?")
  );
  if (boundary >= Math.min(80, Math.floor(limit * 0.45))) {
    return head.slice(0, boundary + 1);
  }
  return `${head}…`;
}

export function looksLikeBoilerplate(value: string, title = ""): boolean {
  const clean = cleanArticleText(value);
  if (!clean || clean.length < 80) {
    return true;
  }

  const head = clean.slice(0, 450);
  const lowerHead = head.toLowerCase();
  const patternHits = BOILERPLATE_PATTERNS.reduce(
    (count, pattern) => count + (pattern.test(lowerHead) ? 1 : 0),
    0
  );
  const punctuationCount = (head.match(/[.!?]/g) ?? []).length;
  const titleSimilarity = title ? tokenJaccardSimilarity(title, head) : 0;

  if (patternHits >= 2) {
    return true;
  }
  if ((lowerHead.startsWith("back to") || lowerHead.startsWith("overview")) && punctuationCount === 0) {
    return true;
  }
  if (patternHits >= 1 && title && titleSimilarity < 0.05) {
    return true;
  }

  return false;
}

function looksLikeBoilerplateSnippet(value: string, title = ""): boolean {
  const clean = cleanArticleText(value);
  if (!clean) {
    return true;
  }

  const head = clean.slice(0, 220).toLowerCase();
  const patternHits = BOILERPLATE_PATTERNS.reduce(
    (count, pattern) => count + (pattern.test(head) ? 1 : 0),
    0
  );

  if (patternHits >= 1) {
    return true;
  }
  if (title && tokenJaccardSimilarity(title, clean) < 0.05 && /^(?:back to|overview|menu)\b/i.test(clean)) {
    return true;
  }

  return false;
}

function stripLeadingAuthorList(value: string): string {
  const clean = cleanArticleText(value);
  if (!looksLikeAuthorListOpening(clean)) {
    return clean;
  }

  const withoutBy = clean.replace(/^by\s+/i, "");
  const stripped = withoutBy
    .replace(/^((?:[A-Z][a-z.'-]+(?:\s+[A-Z][a-z.'-]+){1,2})(?:,\s*|\s+and\s+))+/, "")
    .replace(/^(?:[A-Z][a-z.'-]+(?:\s+[A-Z][a-z.'-]+){1,2})\s+/, "")
    .trim();

  return stripped || clean;
}

function normalizeSentence(value: string): string {
  return cleanArticleText(value)
    .toLowerCase()
    .replace(/["'`]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function splitIntoSentences(value: string): string[] {
  return cleanArticleText(value)
    .split(/(?<=[.!?])\s+|(?<=;)\s+(?=[A-Z])/)
    .map((chunk) => chunk.trim())
    .filter(Boolean);
}

export function containsArtifactDebris(value: string): boolean {
  const clean = value.trim();
  const lower = clean.toLowerCase();
  const htmlEntityHits = (clean.match(/&(?:#x[0-9a-f]+|#\d+|[a-z]+);/gi) ?? []).length;

  if (!clean) {
    return true;
  }

  if (/<[^>]+>/.test(clean) || htmlEntityHits > 0) {
    return true;
  }
  if (/(?:\.\s*){3,}|…{2,}/.test(clean)) {
    return true;
  }
  if (/\b(?:javascript:|function\s*\(|window\.|document\.|click here|read more|newsletter)\b/i.test(clean)) {
    return true;
  }
  if ((lower.match(/[|<>]/g) ?? []).length >= 4) {
    return true;
  }

  return false;
}

export function looksLikeAuthorListOpening(value: string): boolean {
  const head = splitIntoSentences(value)[0] ?? cleanArticleText(value).slice(0, 180);
  if (!head) {
    return false;
  }

  if (/^by\s+[A-Z]/i.test(head)) {
    return true;
  }
  if (/\b(?:staff writer|staff reporter|reporter|editor|contributor|contributing editor)\b/i.test(head)) {
    return true;
  }

  const names = head.match(/[A-Z][a-z.'-]+(?:\s+[A-Z][a-z.'-]+){1,2}/g) ?? [];
  const separators = (head.match(/(?:,\s*|\s+\|\s+|\s+and\s+)/g) ?? []).length;
  if (names.length >= 2 && separators >= 1 && !ACTION_VERB_PATTERN.test(head) && !/\bteam|researchers?\b/i.test(head)) {
    return true;
  }

  return false;
}

export function hasRepeatedSentences(value: string): boolean {
  const seen = new Set<string>();
  for (const sentence of splitIntoSentences(value)) {
    const normalized = normalizeSentence(sentence);
    if (normalized.length < 24) {
      continue;
    }
    if (seen.has(normalized)) {
      return true;
    }
    seen.add(normalized);
  }
  return false;
}

export function isLowSignalFragment(value: string, title = ""): boolean {
  const clean = cleanArticleText(value);
  if (!clean) {
    return true;
  }
  if (looksLikeBoilerplateSnippet(clean, title) || looksLikeAuthorListOpening(clean) || containsArtifactDebris(clean)) {
    return true;
  }
  if (/^(?:updated|listen|watch|share|copy link|read more)\b/i.test(clean)) {
    return true;
  }
  if (clean.length < 45 && !CONCRETE_DETAIL_PATTERN.test(clean) && tokenJaccardSimilarity(title, clean) > 0.5) {
    return true;
  }
  if (!/[.!?]$/.test(clean) && clean.length < 90) {
    return true;
  }

  return false;
}

function scoreSummarySentence(sentence: string, title: string, index: number): number {
  const clean = cleanArticleText(sentence);
  if (!clean) {
    return Number.NEGATIVE_INFINITY;
  }

  let score = 0;
  score += Math.min(clean.length, 220) / 220;
  score += Math.min(tokenJaccardSimilarity(title, clean), 0.45);
  score += (clean.match(/[0-9]/g) ?? []).length > 0 ? 0.25 : 0;
  score += CONCRETE_DETAIL_PATTERN.test(clean) ? 0.6 : 0;
  score += ACTION_VERB_PATTERN.test(clean) ? 0.35 : 0;
  score += /^(?:it also|also|additionally|meanwhile)\b/i.test(clean) ? -0.4 : 0;
  score += ACTION_VERB_PATTERN.test(clean) && !/^(?:it|this)\s+also\b/i.test(clean) ? 0.3 : 0;
  score += index === 0 ? 0.2 : index === 1 ? 0.1 : 0;
  score -= tokenJaccardSimilarity(title, clean) > 0.82 ? 1 : 0;
  score -= isLowSignalFragment(clean, title) ? 2.5 : 0;
  score -= looksLikeBoilerplateSnippet(clean, title) ? 2 : 0;
  return score;
}

function buildSummarySentencePool(value: string, title = ""): string[] {
  const clean = stripLeadingAuthorList(value);
  const sentences = splitIntoSentences(clean);
  const unique = new Set<string>();
  const filtered = sentences.filter((sentence) => {
    const normalized = normalizeSentence(sentence);
    if (!normalized || unique.has(normalized)) {
      return false;
    }
    unique.add(normalized);
    return !looksLikeBoilerplateSnippet(sentence, title) &&
      !looksLikeAuthorListOpening(sentence) &&
      !containsArtifactDebris(sentence) &&
      !isLowSignalFragment(sentence, title);
  });

  if (filtered.length > 0) {
    return filtered;
  }

  return clean ? [clean] : [];
}

function selectRankedSentences(value: string, title = "", excludedText = ""): string[] {
  const excluded = cleanArticleText(excludedText);
  return buildSummarySentencePool(value, title)
    .map((sentence, index) => ({
      sentence,
      score: scoreSummarySentence(sentence, title, index),
      distinctness: excluded ? 1 - tokenJaccardSimilarity(excluded, sentence) : 1
    }))
    .filter((item) => item.distinctness > 0.24)
    .sort((left, right) => (right.score + right.distinctness) - (left.score + left.distinctness))
    .map((item) => item.sentence);
}

export function selectSupportingExcerpt(
  value: string,
  title = "",
  excludedText = "",
  maxLength = 240
): string {
  const clean = stripLeadingAuthorList(value);
  if (!clean) {
    return "No summary could be generated from the source content.";
  }

  const best = selectRankedSentences(clean, title, excludedText)[0];
  if (best) {
    return truncateText(best, maxLength);
  }

  return truncateText(clean, maxLength);
}

function findNarrativeExcerpt(clean: string): string | null {
  const descriptivePattern =
    /\b(?:This|These|The|An|A|We)\b[^.?!]{0,48}\b(?:introduces|explains|details|describes|walkthrough|walks through|presents|shows|covers)\b[^.?!]{20,260}/i;
  const descriptiveMatch = clean.match(descriptivePattern);
  if (descriptiveMatch?.[0]) {
    return descriptiveMatch[0].trim();
  }

  const delayedNarrative = clean
    .slice(24)
    .match(/\b(?:This|These|The|An|A|We)\b[^.?!]{40,260}/i);
  if (delayedNarrative?.[0]) {
    return delayedNarrative[0].trim();
  }

  return null;
}

export function selectMeaningfulExcerpt(value: string, title = "", maxLength = 240): string {
  const clean = stripLeadingAuthorList(value);
  if (!clean) {
    return "No summary could be generated from the source content.";
  }

  const narrativeExcerpt = findNarrativeExcerpt(clean);
  if (
    narrativeExcerpt &&
    !looksLikeBoilerplateSnippet(narrativeExcerpt, title) &&
    !looksLikeAuthorListOpening(narrativeExcerpt) &&
    !containsArtifactDebris(narrativeExcerpt) &&
    !isLowSignalFragment(narrativeExcerpt, title)
  ) {
    return truncateText(narrativeExcerpt, maxLength);
  }

  const best = selectRankedSentences(clean, title)[0] ?? clean;
  return truncateText(best, maxLength);
}

export function fallbackSummary(value: string, maxLength = 240): string {
  return selectMeaningfulExcerpt(value, "", maxLength);
}

export function buildFallbackSummaryParts(
  value: string,
  title = "",
  shortLength = 220,
  longLength = 500
): { shortSummary: string; longSummary: string } {
  const clean = stripLeadingAuthorList(value);
  if (!clean) {
    const fallback = "No summary could be generated from the source content.";
    return {
      shortSummary: fallback,
      longSummary: fallback
    };
  }

  const ranked = selectRankedSentences(clean, title);
  const shortSentence = ranked[0] ?? clean;
  const shortSummary = truncateAtSentenceBoundary(shortSentence, shortLength);
  const supportingSentences = ranked.filter(
    (sentence) => tokenJaccardSimilarity(sentence, shortSentence) < 0.65
  );
  const longSource = supportingSentences.slice(0, 2).join(" ");
  const longSummary = longSource
    ? truncateAtSentenceBoundary(longSource, longLength)
    : "The source item is brief, so no separate supporting detail was available.";

  return {
    shortSummary,
    longSummary
  };
}

export function buildFallbackWhyItMatters(category: SourceCategory, value: string): string {
  const clean = cleanArticleText(value).toLowerCase();

  if (category === "research") {
    if (/\b(?:benchmark|evaluation|eval|accuracy|performance|leaderboard)\b/.test(clean)) {
      return "This result could affect how teams evaluate model quality and compare new systems against their own benchmarks.";
    }
    if (/\b(?:open[- ]source|weights|github|code|reproduce|reproducibility)\b/.test(clean)) {
      return "This research may influence open-source implementation choices and reproducibility work for applied AI teams.";
    }
    if (/\b(?:safety|alignment|risk|policy|governance)\b/.test(clean)) {
      return "This research may shape safety methods or evaluation requirements around advanced AI systems.";
    }
    return "This research item may influence model capabilities, evaluation practice, or implementation choices that practitioners track closely.";
  }

  if (/\b(?:valuation|fundraise|funding|round|revenue|arr|investors?)\b/.test(clean)) {
    return "The financing data is a useful signal for how aggressively investors are pricing AI platform growth.";
  }
  if (/\b(?:doctor|clinician|clinical|patient|healthcare|medical)\b/.test(clean)) {
    return "Healthcare AI updates affect evaluation, safety, and workflow requirements before clinical deployment.";
  }
  if (/\b(?:lawyer|legal|law firm|contract|litigation)\b/.test(clean)) {
    return "Legal AI adoption can reshape vendor comparisons for firms and corporate legal teams with high document workloads.";
  }
  if (/\b(?:cyber|security|defender|vulnerability|red team)\b/.test(clean)) {
    return "Security-focused access rules can change who can test advanced AI tools before broader release.";
  }
  if (/\b(?:pricing|price|cost|credits|subscription|billing)\b/.test(clean)) {
    return "This item could shift budget assumptions or vendor comparisons for teams already spending on AI products.";
  }
  if (/\b(?:api|sdk|integration|migration|compatibility|developer|developers)\b/.test(clean)) {
    return "This item suggests near-term integration or migration work for teams building on current AI platforms.";
  }
  if (/\b(?:enterprise|customer|customers|partner|availability|rollout|preview|region)\b/.test(clean)) {
    return "This item may change adoption timing or platform availability for product teams watching the market.";
  }
  if (/\b(?:gpu|chip|datacenter|inference|training|infrastructure|latency)\b/.test(clean)) {
    return "This item may affect deployment capacity, performance expectations, or infrastructure planning for AI systems.";
  }
  if (/\b(?:safety|compliance|regulation|regulatory|policy)\b/.test(clean)) {
    return "This item may affect release gating, compliance planning, or operational risk decisions for production AI systems.";
  }

  return "This item appears material to the current AI product and platform landscape.";
}

export function extractJsonObject(value: string): string | null {
  const start = value.indexOf("{");
  const end = value.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    return null;
  }
  return value.slice(start, end + 1);
}
