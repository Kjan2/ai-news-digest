import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFallbackWhyItMatters,
  cleanArticleText,
  buildFallbackSummaryParts,
  canonicalizeUrl,
  tokenJaccardSimilarity,
  fallbackSummary,
  selectMeaningfulExcerpt,
  selectSupportingExcerpt,
  truncateAtSentenceBoundary
} from "../src/lib/utils/text.js";

test("canonicalizeUrl strips tracking parameters", () => {
  assert.equal(
    canonicalizeUrl("https://example.com/path?utm_source=x&id=42#fragment"),
    "https://example.com/path?id=42"
  );
});

test("tokenJaccardSimilarity identifies close titles", () => {
  const similarity = tokenJaccardSimilarity(
    "OpenAI releases a new reasoning model",
    "OpenAI releases new reasoning model"
  );
  assert.ok(similarity > 0.6);
});

test("fallbackSummary trims to requested size", () => {
  const summary = fallbackSummary("<p>Hello world ".repeat(40), 80);
  assert.ok(summary.length <= 80);
});

test("selectSupportingExcerpt prefers a different sentence than the preview", () => {
  const text = [
    "Single article title.",
    "This article explains a new model launch and why it matters for developers using AI APIs.",
    "It also outlines rollout timing, pricing implications, and expected integration work for existing tools."
  ].join(" ");
  const preview = selectMeaningfulExcerpt(text, "Single article title", 220);
  const supporting = selectSupportingExcerpt(text, "Single article title", preview, 220);
  assert.notEqual(supporting, preview);
  assert.match(supporting, /rollout timing|pricing implications|integration work/i);
});

test("fallbackSummary skips author-list openings and HTML entity debris", () => {
  const text = [
    "By Jane Doe and John Roe",
    "OpenAI launched a hosted agent API for developers building workflow tools.",
    "The rollout starts in preview&nbsp; and includes migration guidance for existing integrations."
  ].join(" ");

  const summary = fallbackSummary(text, 220);
  assert.doesNotMatch(summary, /^By Jane Doe/i);
  assert.doesNotMatch(summary, /&nbsp;/i);
  assert.match(summary, /hosted agent api|migration guidance|preview/i);
});

test("fallback summary parts avoid duplicate sentences between lead and support", () => {
  const text = [
    "Agent platform update.",
    "The company launched a hosted agent API for developers building workflow tools.",
    "The company launched a hosted agent API for developers building workflow tools.",
    "The rollout starts in preview and includes migration guidance for existing integrations.",
    "It also changes pricing expectations for teams planning broader deployment."
  ].join(" ");

  const { shortSummary, longSummary } = buildFallbackSummaryParts(text, "Agent platform update", 220, 500);
  assert.notEqual(shortSummary, longSummary);
  assert.ok(!longSummary.includes(shortSummary));
  assert.match(shortSummary, /hosted agent api|preview/i);
  assert.match(longSummary, /migration guidance|pricing expectations/i);
});

test("cleanArticleText strips arxiv feed preamble before fallback selection", () => {
  const text = "arXiv:2604.26999v1 Announce Type: new Abstract: Physics-informed neural networks approximate PDE solutions.";

  assert.equal(cleanArticleText(text), "Physics-informed neural networks approximate PDE solutions.");
});

test("truncateAtSentenceBoundary avoids broken trailing word fragments when possible", () => {
  const text = [
    "Apple reported $8.4 billion in Mac revenue for the quarter.",
    "The company linked the beat to demand for AI development workloads across enterprise users."
  ].join(" ");

  assert.equal(
    truncateAtSentenceBoundary(text, 80),
    "Apple reported $8.4 billion in Mac revenue for the quarter."
  );
});

test("fallback summary parts do not duplicate a one-sentence source stub", () => {
  const text = "OpenAI will begin rolling out its cybersecurity testing tool only to critical cyber defenders at first.";

  const { shortSummary, longSummary } = buildFallbackSummaryParts(text, "OpenAI restricts access to Cyber", 220, 500);

  assert.match(shortSummary, /cybersecurity testing tool/i);
  assert.equal(longSummary, "The source item is brief, so no separate supporting detail was available.");
});

test("fallback why-it-matters uses more specific industry signals", () => {
  assert.match(
    buildFallbackWhyItMatters("industry", "Anthropic is targeting a $900 billion valuation in a funding round with investors."),
    /investors|platform growth/i
  );
  assert.match(
    buildFallbackWhyItMatters("industry", "OpenAI limited its cyber security testing tool to critical defenders."),
    /security|access/i
  );
});
