import crypto from "node:crypto";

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

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

export function stripHtml(value: string): string {
  return value
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function cleanArticleText(value: string): string {
  return stripHtml(value)
    .replace(/\s+\|\s+/g, ". ")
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

function splitIntoChunks(value: string): string[] {
  return cleanArticleText(value)
    .split(/(?<=[.!?])\s+/)
    .map((chunk) => chunk.trim())
    .filter(Boolean);
}

export function selectSupportingExcerpt(
  value: string,
  title = "",
  excludedText = "",
  maxLength = 240
): string {
  const clean = cleanArticleText(value);
  if (!clean) {
    return "No summary could be generated from the source content.";
  }

  const excluded = cleanArticleText(excludedText);
  const chunks = splitIntoChunks(clean).filter((chunk) => !looksLikeBoilerplate(chunk, title));
  const ranked = (chunks.length > 0 ? chunks : [clean])
    .map((chunk) => ({
      chunk,
      distinctness: excluded ? 1 - tokenJaccardSimilarity(excluded, chunk) : 1,
      score:
        (1 - tokenJaccardSimilarity(title, chunk)) * 0.8 +
        Math.min(chunk.length, 220) / 220 +
        ((chunk.match(/[.!?]/g) ?? []).length > 0 ? 0.4 : 0)
    }))
    .filter((item) => item.distinctness > 0.2)
    .sort((left, right) => (right.distinctness + right.score) - (left.distinctness + left.score));

  const best = ranked[0]?.chunk;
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
  const clean = cleanArticleText(value);
  if (!clean) {
    return "No summary could be generated from the source content.";
  }

  const narrativeExcerpt = findNarrativeExcerpt(clean);
  if (narrativeExcerpt && !looksLikeBoilerplate(narrativeExcerpt, title)) {
    return truncateText(narrativeExcerpt, maxLength);
  }

  const chunks = splitIntoChunks(clean).filter((chunk) => !looksLikeBoilerplate(chunk, title));
  const ranked = (chunks.length > 0 ? chunks : [clean])
    .map((chunk) => ({
      chunk,
      score:
        tokenJaccardSimilarity(title, chunk) * 4 +
        Math.min(chunk.length, 220) / 220 +
        ((chunk.match(/[.!?]/g) ?? []).length > 0 ? 0.5 : 0)
    }))
    .sort((left, right) => right.score - left.score);

  const best = ranked[0]?.chunk ?? clean;
  return truncateText(best, maxLength);
}

export function fallbackSummary(value: string, maxLength = 240): string {
  return selectMeaningfulExcerpt(value, "", maxLength);
}

export function extractJsonObject(value: string): string | null {
  const start = value.indexOf("{");
  const end = value.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    return null;
  }
  return value.slice(start, end + 1);
}
