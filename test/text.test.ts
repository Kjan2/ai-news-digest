import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalizeUrl,
  tokenJaccardSimilarity,
  fallbackSummary,
  selectMeaningfulExcerpt,
  selectSupportingExcerpt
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
