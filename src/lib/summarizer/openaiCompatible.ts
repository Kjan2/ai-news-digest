import { z } from "zod";
import type {
  ProviderConfig,
  RawItem,
  StoryCluster,
  SummarizedCluster,
  SummarizedClusterResult,
  SummaryAttemptDiagnostics
} from "../types.js";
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

const OPENROUTER_MODEL_CACHE_TTL_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX_RETRIES = 3;
const RATE_LIMIT_BASE_DELAY_MS = 1200;
const RATE_LIMIT_MAX_DELAY_MS = 15000;
const SUMMARY_JSON_TEMPLATE = [
  "{",
  '  "title": "Specific news headline",',
  '  "shortSummary": "One to two sentences leading with what happened.",',
  '  "longSummary": "Two to three sentences with concrete supporting detail from the payload.",',
  '  "whyItMatters": "One sentence explaining the practical implication.",',
  '  "tags": ["category", "topic"]',
  "}"
].join("\n");
const BEST_EFFORT_JSON_PROMPT = [
  "Return only valid JSON matching this exact template.",
  "Do not wrap the JSON in markdown, code fences, explanations, or prose.",
  SUMMARY_JSON_TEMPLATE
].join("\n");

type SummaryParseStatus = "valid" | "invalid_json" | "invalid_shape";

interface SummaryParseResult {
  status: SummaryParseStatus;
  summary: SummarizedCluster | null;
  schemaIssues: string[];
}

interface SummaryRequestConfig {
  payload: object;
  systemPrompt: string;
  rewritePrompt: string;
  contextTitle: string;
  sourceText: string;
  category: StoryCluster["category"];
}

type SummaryAttemptStage = SummaryAttemptDiagnostics["stage"];
type ProviderFailureKind = NonNullable<SummaryAttemptDiagnostics["providerFailureKind"]>;
type ModelCapability = NonNullable<SummaryAttemptDiagnostics["modelCapability"]>;
type ResponseFormatKind = NonNullable<SummaryAttemptDiagnostics["responseFormatKind"]>;

interface ModelCapabilityResult {
  capability: ModelCapability;
  reason?: string;
}

interface OpenRouterModelMetadata {
  id: string;
  supported_parameters?: unknown;
  architecture?: {
    modality?: unknown;
    output_modalities?: unknown;
  };
}

interface OpenRouterModelsResponse {
  data?: OpenRouterModelMetadata[];
}

const openRouterModelCache = new Map<string, {
  fetchedAt: number;
  models: OpenRouterModelMetadata[];
}>();

type CompletionResult =
  | {
    ok: true;
    text: string;
    modelCapability: ModelCapability;
    modelCapabilityReason?: string;
    responseFormatKind: ResponseFormatKind;
    retriedWithoutResponseFormat: boolean;
    responseFormatRetryHttpStatus?: number;
    responseFormatRetryErrorCode?: string;
    rateLimitRetryCount: number;
  }
  | {
    ok: false;
    failureKind: ProviderFailureKind;
    httpStatus?: number;
    providerErrorCode?: string;
    errorBody?: string;
    retryAfterMs?: number | null;
    modelCapability: ModelCapability;
    modelCapabilityReason?: string;
    responseFormatKind: ResponseFormatKind;
    retriedWithoutResponseFormat: boolean;
    responseFormatRetryHttpStatus?: number;
    responseFormatRetryErrorCode?: string;
    rateLimitRetryCount: number;
  };

interface SummaryRequestResult {
  summary: SummarizedCluster | null;
  fallbackReason: "provider_request_failed" | "model_output_rejected";
  attempts: SummaryAttemptDiagnostics[];
}

interface EvaluatedSummaryAttempt {
  summary: SummarizedCluster | null;
  status: SummaryParseStatus | null;
  schemaIssues: string[];
  qualityIssues: string[];
}

type RecoveryKind = NonNullable<SummaryAttemptDiagnostics["recoveryKind"]>;

function addTerminalPunctuation(value: string): string {
  const clean = value.trim();
  if (!clean || /[.!?]$/.test(clean) || /(?:\.\.\.|…)$/.test(clean) || /[:,;]$/.test(clean)) {
    return clean;
  }
  return `${clean}.`;
}

function normalizeSummary(summary: SummarizedCluster): SummarizedCluster {
  const normalizedTags = [...new Set(
    summary.tags
      .map((tag) => cleanArticleText(tag).toLowerCase())
      .filter(Boolean)
  )].slice(0, 5);

  return {
    title: truncateText(cleanArticleText(summary.title), 160),
    shortSummary: truncateText(addTerminalPunctuation(cleanArticleText(summary.shortSummary)), 260),
    longSummary: truncateText(addTerminalPunctuation(cleanArticleText(summary.longSummary)), 560),
    whyItMatters: truncateText(addTerminalPunctuation(cleanArticleText(summary.whyItMatters)), 240),
    tags: normalizedTags
  };
}

function summarizeSchemaIssues(error: z.ZodError): string[] {
  return error.issues
    .map((issue) => {
      const path = issue.path.join(".") || "root";
      return `${path}: ${issue.message}`;
    })
    .slice(0, 8);
}

function parseSummaryText(value: string): SummaryParseResult {
  const jsonText = extractJsonObject(value);
  if (!jsonText) {
    return {
      status: "invalid_json",
      summary: null,
      schemaIssues: []
    };
  }

  try {
    const parsed = JSON.parse(jsonText) as unknown;
    const result = summarySchema.safeParse(parsed);
    if (!result.success) {
      return {
        status: "invalid_shape",
        summary: null,
        schemaIssues: summarizeSchemaIssues(result.error)
      };
    }

    const normalized = normalizeSummary(result.data);
    const normalizedResult = summarySchema.safeParse(normalized);
    return {
      status: normalizedResult.success ? "valid" : "invalid_shape",
      summary: normalizedResult.success ? normalizedResult.data : null,
      schemaIssues: normalizedResult.success ? [] : summarizeSchemaIssues(normalizedResult.error)
    };
  } catch {
    return {
      status: "invalid_json",
      summary: null,
      schemaIssues: []
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function cleanStringField(value: unknown): string | undefined {
  return typeof value === "string" ? cleanArticleText(value) : undefined;
}

function getFirstString(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = cleanStringField(record[key]);
    if (value) {
      return value;
    }
  }
  return undefined;
}

function valueOrFallback(value: string | undefined, minLength: number, fallback: string): string {
  return value && value.length >= minLength ? value : fallback;
}

function normalizeCandidateTags(value: unknown): string[] {
  const values = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[,;\n]/)
      : [];
  return [...new Set(
    values
      .map((tag) => cleanArticleText(String(tag)).replace(/^#/, "").toLowerCase())
      .filter(Boolean)
  )].slice(0, 5);
}

function unwrapSummaryCandidate(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) {
    return null;
  }

  for (const key of ["result", "output"]) {
    if (isRecord(value[key])) {
      return unwrapSummaryCandidate(value[key]) ?? value[key];
    }
  }

  if (isRecord(value.summary)) {
    const { summary: _summary, ...rest } = value;
    return {
      ...rest,
      ...value.summary
    };
  }

  return value;
}

function coerceSummaryObject(value: unknown, config: SummaryRequestConfig): SummarizedCluster {
  const record = unwrapSummaryCandidate(value) ?? {};
  const fallbackParts = buildFallbackSummaryParts(config.sourceText, config.contextTitle, 220, 500);
  const fallbackWhyItMatters = buildFallbackWhyItMatters(config.category, config.sourceText);
  const tags = normalizeCandidateTags(record.tags ?? record.tag ?? record.topics);

  return {
    title: valueOrFallback(getFirstString(record, ["title", "headline", "name"]), 5, config.contextTitle),
    shortSummary: valueOrFallback(getFirstString(record, ["shortSummary", "short_summary", "summary"]), 20, fallbackParts.shortSummary),
    longSummary: valueOrFallback(getFirstString(record, ["longSummary", "long_summary", "details", "detail"]), 40, fallbackParts.longSummary),
    whyItMatters: valueOrFallback(getFirstString(record, ["whyItMatters", "why_it_matters", "impact"]), 20, fallbackWhyItMatters),
    tags: tags.length > 0 ? tags : [config.category]
  };
}

function parseLabelledSummary(value: string): Record<string, unknown> | null {
  const fields: Record<string, string> = {};
  let currentKey: string | null = null;
  const labelPattern = /^(title|headline|short summary|short_summary|summary|long summary|long_summary|details|why it matters|why_it_matters|impact|tags?)\s*:\s*(.*)$/i;

  for (const rawLine of value.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    const match = labelPattern.exec(line);
    if (match) {
      currentKey = match[1]!.toLowerCase().replace(/\s+/g, "_");
      fields[currentKey] = match[2]?.trim() ?? "";
      continue;
    }
    if (currentKey) {
      fields[currentKey] = `${fields[currentKey]} ${line}`.trim();
    }
  }

  return Object.keys(fields).length > 0 ? fields : null;
}

function validateRecoveredSummary(
  summary: SummarizedCluster,
  contextTitle: string
): EvaluatedSummaryAttempt {
  const normalized = normalizeSummary(summary);
  const result = summarySchema.safeParse(normalized);
  if (!result.success) {
    return {
      summary: null,
      status: "invalid_shape",
      schemaIssues: summarizeSchemaIssues(result.error),
      qualityIssues: []
    };
  }

  const qualityIssues = detectSummaryQualityIssues(result.data, contextTitle);
  return {
    summary: qualityIssues.length === 0 ? result.data : null,
    status: "valid",
    schemaIssues: [],
    qualityIssues
  };
}

function recoverSummaryLocally(
  text: string,
  config: SummaryRequestConfig
): { evaluated: EvaluatedSummaryAttempt; recoveryKind: RecoveryKind } | null {
  const jsonText = extractJsonObject(text);
  if (jsonText) {
    try {
      const parsed = JSON.parse(jsonText) as unknown;
      return {
        evaluated: validateRecoveredSummary(coerceSummaryObject(parsed, config), config.contextTitle),
        recoveryKind: "local_shape_coercion"
      };
    } catch {
      // Fall through to labelled text parsing.
    }
  }

  const labelled = parseLabelledSummary(text);
  if (!labelled) {
    return null;
  }

  return {
    evaluated: validateRecoveredSummary(coerceSummaryObject(labelled, config), config.contextTitle),
    recoveryKind: "local_label_parse"
  };
}

function isResponseFormatUnsupported(status: number, message: string): boolean {
  if (status !== 400 && status !== 422) {
    return false;
  }
  return /response_format|json_object|json mode|unsupported|not supported|unknown parameter|unrecognized parameter/i.test(message);
}

function sanitizeProviderErrorCode(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") {
    return undefined;
  }
  const clean = String(value).trim();
  if (!clean || clean.length > 96) {
    return undefined;
  }
  return /^[a-z0-9_.:-]+$/i.test(clean) ? clean : undefined;
}

function extractProviderErrorCode(body: string): string | undefined {
  if (!body.trim()) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(body) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return undefined;
    }
    const record = parsed as Record<string, unknown>;
    const error = record.error;
    if (error && typeof error === "object") {
      const errorRecord = error as Record<string, unknown>;
      return sanitizeProviderErrorCode(errorRecord.code) ??
        sanitizeProviderErrorCode(errorRecord.type);
    }
    return sanitizeProviderErrorCode(record.code) ??
      sanitizeProviderErrorCode(record.error_code) ??
      sanitizeProviderErrorCode(record.type);
  } catch {
    return undefined;
  }
}

function classifyRequestError(error: unknown): ProviderFailureKind {
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return "timeout";
  }
  if (error instanceof Error && /abort|timeout/i.test(`${error.name} ${error.message}`)) {
    return "timeout";
  }
  return "request_error";
}

function extractContentPartText(part: unknown): string {
  if (typeof part === "string") {
    return part;
  }
  if (!part || typeof part !== "object") {
    return "";
  }

  const record = part as Record<string, unknown>;
  const text = record.text ?? record.content ?? record.output_text;
  if (typeof text === "string") {
    return text;
  }
  if (text && typeof text === "object") {
    const nestedText = (text as Record<string, unknown>).value;
    return typeof nestedText === "string" ? nestedText : "";
  }
  return "";
}

function extractMessageContentText(content: unknown): string | null {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content.map(extractContentPartText).join("");
  }
  if (content && typeof content === "object") {
    return extractContentPartText(content);
  }
  return null;
}

function hasProviderErrorPayload(raw: unknown): boolean {
  return Boolean(raw && typeof raw === "object" && "error" in raw);
}

function extractCompletionText(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const choices = (raw as {
    choices?: Array<{
      text?: unknown;
      delta?: { content?: unknown };
      message?: {
        content?: unknown;
      };
    }>;
  }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return null;
  }

  const choice = choices[0];
  const messageText = extractMessageContentText(choice?.message?.content);
  const text = messageText ??
    extractMessageContentText(choice?.text) ??
    extractMessageContentText(choice?.delta?.content);
  return text?.trim() || "";
}

function isOpenRouterBaseUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    const path = url.pathname.replace(/\/+$/, "");
    return url.hostname === "openrouter.ai" && path === "/api/v1";
  } catch {
    return false;
  }
}

function getOpenRouterCacheKey(provider: ProviderConfig): string {
  return `${provider.baseUrl}|${provider.apiKey}`;
}

function hasTextOutput(model: OpenRouterModelMetadata): boolean {
  const outputModalities = model.architecture?.output_modalities;
  if (Array.isArray(outputModalities)) {
    return outputModalities.some((modality) => String(modality).toLowerCase() === "text");
  }

  const modality = model.architecture?.modality;
  if (typeof modality === "string") {
    return /(?:^|->)text(?:$|,|\s)/i.test(modality);
  }

  return true;
}

function classifyOpenRouterModel(model: OpenRouterModelMetadata | undefined): ModelCapabilityResult {
  if (!model) {
    return {
      capability: "unsupported",
      reason: "model not found in OpenRouter metadata"
    };
  }

  if (!hasTextOutput(model)) {
    return {
      capability: "unsupported",
      reason: "model does not advertise text output"
    };
  }

  const supportedParameters = Array.isArray(model.supported_parameters)
    ? model.supported_parameters.map((parameter) => String(parameter))
    : [];
  if (supportedParameters.includes("response_format")) {
    return { capability: "json_mode" };
  }

  return {
    capability: "best_effort_json",
    reason: "model does not advertise response_format support"
  };
}

async function fetchOpenRouterModels(provider: ProviderConfig): Promise<OpenRouterModelMetadata[]> {
  const cacheKey = getOpenRouterCacheKey(provider);
  const cached = openRouterModelCache.get(cacheKey);
  const now = Date.now();
  if (cached && now - cached.fetchedAt < OPENROUTER_MODEL_CACHE_TTL_MS) {
    return cached.models;
  }

  const response = await fetch(`${provider.baseUrl}/models`, {
    method: "GET",
    headers: {
      authorization: `Bearer ${provider.apiKey}`
    },
    signal: AbortSignal.timeout(20000)
  });

  if (!response.ok) {
    throw new Error(`OpenRouter model metadata lookup failed with status ${response.status}.`);
  }

  const payload = await response.json().catch(() => null) as OpenRouterModelsResponse | null;
  const models = Array.isArray(payload?.data) ? payload.data : [];
  openRouterModelCache.set(cacheKey, {
    fetchedAt: now,
    models
  });
  return models;
}

async function resolveModelCapability(provider: ProviderConfig): Promise<ModelCapabilityResult> {
  if (!isOpenRouterBaseUrl(provider.baseUrl)) {
    return { capability: "unknown" };
  }

  try {
    const models = await fetchOpenRouterModels(provider);
    return classifyOpenRouterModel(models.find((model) => model.id === provider.model));
  } catch (error) {
    return {
      capability: "unknown",
      reason: error instanceof Error ? error.message : "OpenRouter model metadata lookup failed"
    };
  }
}

function shouldUseResponseFormat(capability: ModelCapability): boolean {
  return capability === "json_mode" || capability === "unknown";
}

function getResponseFormatFallbackOrder(modelCapability: ModelCapabilityResult): ResponseFormatKind[] {
  return shouldUseResponseFormat(modelCapability.capability)
    ? ["json_schema", "json_object", "none"]
    : ["none"];
}

function buildResponseFormat(kind: ResponseFormatKind): object | null {
  if (kind === "json_schema") {
    return {
      type: "json_schema",
      json_schema: {
        name: "news_summary",
        strict: true,
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["title", "shortSummary", "longSummary", "whyItMatters", "tags"],
          properties: {
            title: {
              type: "string",
              minLength: 5
            },
            shortSummary: {
              type: "string",
              minLength: 20
            },
            longSummary: {
              type: "string",
              minLength: 40
            },
            whyItMatters: {
              type: "string",
              minLength: 20
            },
            tags: {
              type: "array",
              maxItems: 5,
              items: {
                type: "string",
                minLength: 1
              }
            }
          }
        }
      }
    };
  }

  if (kind === "json_object") {
    return { type: "json_object" };
  }

  return null;
}

function buildSystemPrompt(systemPrompt: string, modelCapability: ModelCapabilityResult, responseFormatKind: ResponseFormatKind): string {
  if (modelCapability.capability !== "best_effort_json" && responseFormatKind !== "none") {
    return systemPrompt;
  }
  return `${systemPrompt}\n\n${BEST_EFFORT_JSON_PROMPT}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function parseRetryAfterMs(value: string | null): number | null {
  if (!value) {
    return null;
  }

  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, RATE_LIMIT_MAX_DELAY_MS);
  }

  const timestamp = Date.parse(value);
  if (!Number.isNaN(timestamp)) {
    return Math.min(Math.max(timestamp - Date.now(), 0), RATE_LIMIT_MAX_DELAY_MS);
  }

  return null;
}

function rateLimitDelayMs(retryIndex: number, retryAfterMs: number | null): number {
  if (retryAfterMs !== null) {
    return retryAfterMs;
  }

  const exponentialDelay = RATE_LIMIT_BASE_DELAY_MS * (2 ** retryIndex);
  const jitter = Math.floor(Math.random() * 250);
  return Math.min(exponentialDelay + jitter, RATE_LIMIT_MAX_DELAY_MS);
}

async function requestCompletionOnce(
  provider: ProviderConfig,
  systemPrompt: string,
  userPayload: object,
  modelCapability: ModelCapabilityResult,
  responseFormatKind: ResponseFormatKind
): Promise<CompletionResult> {
  const responseFormat = buildResponseFormat(responseFormatKind);
  const payload = {
    model: provider.model,
    temperature: 0,
    ...(responseFormat ? { response_format: responseFormat } : {}),
    messages: [
      {
        role: "system",
        content: buildSystemPrompt(systemPrompt, modelCapability, responseFormatKind)
      },
      {
        role: "user",
        content: JSON.stringify(userPayload)
      }
    ]
  };

  let response: Response;
  try {
    response = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${provider.apiKey}`
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(45000)
    });
  } catch (error) {
    return {
      ok: false,
      failureKind: classifyRequestError(error),
      modelCapability: modelCapability.capability,
      modelCapabilityReason: modelCapability.reason,
      responseFormatKind,
      retriedWithoutResponseFormat: false,
      rateLimitRetryCount: 0
    };
  }

  if (!response.ok) {
    const errorBody = await response.text().catch(() => "");
    return {
      ok: false,
      failureKind: "http_error",
      httpStatus: response.status,
      providerErrorCode: extractProviderErrorCode(errorBody),
      errorBody,
      retryAfterMs: parseRetryAfterMs(response.headers.get("retry-after")),
      modelCapability: modelCapability.capability,
      modelCapabilityReason: modelCapability.reason,
      responseFormatKind,
      retriedWithoutResponseFormat: false,
      rateLimitRetryCount: 0
    };
  }

  const raw = await response.json().catch(() => null);
  if (hasProviderErrorPayload(raw)) {
    return {
      ok: false,
      failureKind: "provider_error_payload",
      providerErrorCode: extractProviderErrorCode(JSON.stringify(raw)),
      modelCapability: modelCapability.capability,
      modelCapabilityReason: modelCapability.reason,
      responseFormatKind,
      retriedWithoutResponseFormat: false,
      rateLimitRetryCount: 0
    };
  }

  const text = extractCompletionText(raw);
  if (text === null) {
    return {
      ok: false,
      failureKind: "invalid_response_shape",
      modelCapability: modelCapability.capability,
      modelCapabilityReason: modelCapability.reason,
      responseFormatKind,
      retriedWithoutResponseFormat: false,
      rateLimitRetryCount: 0
    };
  }
  if (!text) {
    return {
      ok: false,
      failureKind: "empty_content",
      modelCapability: modelCapability.capability,
      modelCapabilityReason: modelCapability.reason,
      responseFormatKind,
      retriedWithoutResponseFormat: false,
      rateLimitRetryCount: 0
    };
  }

  return {
    ok: true,
    text,
    modelCapability: modelCapability.capability,
    modelCapabilityReason: modelCapability.reason,
    responseFormatKind,
    retriedWithoutResponseFormat: false,
    rateLimitRetryCount: 0
  };
}

async function requestCompletionWithRateLimitRetries(
  provider: ProviderConfig,
  systemPrompt: string,
  userPayload: object,
  modelCapability: ModelCapabilityResult,
  responseFormatKind: ResponseFormatKind
): Promise<CompletionResult> {
  let retryCount = 0;
  let result = await requestCompletionOnce(provider, systemPrompt, userPayload, modelCapability, responseFormatKind);

  while (!result.ok && result.failureKind === "http_error" && result.httpStatus === 429 && retryCount < RATE_LIMIT_MAX_RETRIES) {
    await sleep(rateLimitDelayMs(retryCount, result.retryAfterMs ?? null));
    retryCount += 1;
    result = await requestCompletionOnce(provider, systemPrompt, userPayload, modelCapability, responseFormatKind);
  }

  return {
    ...result,
    rateLimitRetryCount: retryCount
  };
}

async function requestCompletion(
  provider: ProviderConfig,
  systemPrompt: string,
  userPayload: object,
  modelCapability: ModelCapabilityResult
): Promise<CompletionResult> {
  const fallbackOrder = getResponseFormatFallbackOrder(modelCapability);
  let lastUnsupportedResponseFormatFailure: Extract<CompletionResult, { ok: false }> | null = null;

  for (const responseFormatKind of fallbackOrder) {
    const result = await requestCompletionWithRateLimitRetries(
      provider,
      systemPrompt,
      userPayload,
      modelCapability,
      responseFormatKind
    );
    if (lastUnsupportedResponseFormatFailure) {
      result.retriedWithoutResponseFormat = responseFormatKind === "none";
      result.responseFormatRetryHttpStatus = lastUnsupportedResponseFormatFailure.httpStatus;
      result.responseFormatRetryErrorCode = lastUnsupportedResponseFormatFailure.providerErrorCode;
    }
    if (result.ok || result.failureKind !== "http_error" || !result.httpStatus) {
      return result;
    }
    if (!isResponseFormatUnsupported(result.httpStatus, result.errorBody ?? "") || responseFormatKind === "none") {
      return result;
    }
    lastUnsupportedResponseFormatFailure = result;
  }

  return {
    ok: false,
    failureKind: "request_error",
    modelCapability: modelCapability.capability,
    modelCapabilityReason: modelCapability.reason,
    responseFormatKind: "none",
    retriedWithoutResponseFormat: true,
    responseFormatRetryHttpStatus: lastUnsupportedResponseFormatFailure?.httpStatus,
    responseFormatRetryErrorCode: lastUnsupportedResponseFormatFailure?.providerErrorCode,
    rateLimitRetryCount: 0
  };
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

function evaluateSummaryAttempt(text: string, contextTitle: string): EvaluatedSummaryAttempt {
  const parsed = parseSummaryText(text);
  if (!parsed.summary) {
    return {
      summary: null,
      status: parsed.status,
      schemaIssues: parsed.schemaIssues,
      qualityIssues: []
    };
  }

  const qualityIssues = detectSummaryQualityIssues(parsed.summary, contextTitle);
  return {
    summary: qualityIssues.length === 0 ? parsed.summary : null,
    status: parsed.status,
    schemaIssues: parsed.schemaIssues,
    qualityIssues
  };
}

function diagnosticsFromCompletionFailure(stage: SummaryAttemptStage, result: Extract<CompletionResult, { ok: false }>): SummaryAttemptDiagnostics {
  return {
    stage,
    providerFailureKind: result.failureKind,
    httpStatus: result.httpStatus,
    providerErrorCode: result.providerErrorCode,
    modelCapability: result.modelCapability,
    modelCapabilityReason: result.modelCapabilityReason,
    responseFormatKind: result.responseFormatKind,
    retriedWithoutResponseFormat: result.retriedWithoutResponseFormat || undefined,
    responseFormatRetryHttpStatus: result.responseFormatRetryHttpStatus,
    responseFormatRetryErrorCode: result.responseFormatRetryErrorCode,
    rateLimitRetryCount: result.rateLimitRetryCount || undefined
  };
}

function diagnosticsFromEvaluation(
  stage: SummaryAttemptStage,
  result: Extract<CompletionResult, { ok: true }>,
  evaluated: EvaluatedSummaryAttempt,
  recoveryKind?: RecoveryKind
): SummaryAttemptDiagnostics {
  return {
    stage,
    parseStatus: evaluated.status ?? undefined,
    recoveryKind,
    qualityIssues: evaluated.qualityIssues.length > 0 ? evaluated.qualityIssues : undefined,
    modelCapability: result.modelCapability,
    modelCapabilityReason: result.modelCapabilityReason,
    responseFormatKind: result.responseFormatKind,
    retriedWithoutResponseFormat: result.retriedWithoutResponseFormat || undefined,
    responseFormatRetryHttpStatus: result.responseFormatRetryHttpStatus,
    responseFormatRetryErrorCode: result.responseFormatRetryErrorCode,
    rateLimitRetryCount: result.rateLimitRetryCount || undefined
  };
}

async function requestAndEvaluateSummary(
  provider: ProviderConfig,
  stage: SummaryAttemptStage,
  systemPrompt: string,
  payload: object,
  contextTitle: string,
  modelCapability: ModelCapabilityResult
): Promise<{
  completion: CompletionResult;
  evaluated: EvaluatedSummaryAttempt | null;
  diagnostics: SummaryAttemptDiagnostics;
}> {
  const completion = await requestCompletion(provider, systemPrompt, payload, modelCapability);
  if (!completion.ok) {
    return {
      completion,
      evaluated: null,
      diagnostics: diagnosticsFromCompletionFailure(stage, completion)
    };
  }

  const evaluated = evaluateSummaryAttempt(completion.text, contextTitle);
  return {
    completion,
    evaluated,
    diagnostics: diagnosticsFromEvaluation(stage, completion, evaluated)
  };
}

function diagnosticsWithRecoveryKind(
  diagnostics: SummaryAttemptDiagnostics,
  recoveryKind: RecoveryKind
): SummaryAttemptDiagnostics {
  return {
    ...diagnostics,
    recoveryKind
  };
}

function buildRepairPayload(
  config: SummaryRequestConfig,
  text: string,
  evaluated: EvaluatedSummaryAttempt | null,
  sourceAttemptLabel: string
): object {
  return {
    request: config.payload,
    malformedResponse: truncateText(text, 6000),
    parseStatus: evaluated?.status ?? "invalid_json",
    schemaIssues: evaluated?.schemaIssues ?? [],
    qualityIssues: evaluated?.qualityIssues ?? [],
    sourceAttempt: sourceAttemptLabel,
    targetJsonTemplate: SUMMARY_JSON_TEMPLATE
  };
}

async function requestRewriteSummary(
  provider: ProviderConfig,
  config: SummaryRequestConfig,
  qualityIssues: string[],
  modelCapability: ModelCapabilityResult
): Promise<SummaryRequestResult> {
  const attempts: SummaryAttemptDiagnostics[] = [];
  const rewrite = await requestAndEvaluateSummary(
    provider,
    "rewrite",
    config.rewritePrompt,
    {
      request: config.payload,
      qualityIssues
    },
    config.contextTitle,
    modelCapability
  );
  attempts.push(rewrite.diagnostics);
  if (!rewrite.completion.ok) {
    return {
      summary: null,
      fallbackReason: "provider_request_failed",
      attempts
    };
  }
  return {
    summary: rewrite.evaluated?.summary ?? null,
    fallbackReason: "model_output_rejected",
    attempts
  };
}

async function requestSummary(
  provider: ProviderConfig,
  config: SummaryRequestConfig
): Promise<SummaryRequestResult> {
  const attempts: SummaryAttemptDiagnostics[] = [];
  const modelCapability = await resolveModelCapability(provider);
  if (modelCapability.capability === "unsupported") {
    return {
      summary: null,
      fallbackReason: "provider_request_failed",
      attempts: [
        {
          stage: "initial",
          providerFailureKind: "request_error",
          modelCapability: modelCapability.capability,
          modelCapabilityReason: modelCapability.reason
        }
      ]
    };
  }

  const initial = await requestAndEvaluateSummary(
    provider,
    "initial",
    config.systemPrompt,
    config.payload,
    config.contextTitle,
    modelCapability
  );
  attempts.push(initial.diagnostics);
  if (!initial.completion.ok) {
    return {
      summary: null,
      fallbackReason: "provider_request_failed",
      attempts
    };
  }
  if (initial.evaluated?.summary) {
    return {
      summary: initial.evaluated.summary,
      fallbackReason: "model_output_rejected",
      attempts
    };
  }

  let rewriteIssues = initial.evaluated?.qualityIssues.length
    ? initial.evaluated.qualityIssues
    : initial.evaluated?.schemaIssues.length
      ? initial.evaluated.schemaIssues
      : ["original response was malformed JSON"];

  let shouldAttemptRepair = initial.evaluated?.status === "invalid_json" || initial.evaluated?.status === "invalid_shape";

  if (shouldAttemptRepair) {
    const localRecovery = recoverSummaryLocally(initial.completion.text, config);
    if (localRecovery) {
      attempts[0] = diagnosticsFromEvaluation(
        "initial",
        initial.completion,
        localRecovery.evaluated,
        localRecovery.recoveryKind
      );
      if (localRecovery.evaluated.summary) {
        return {
          summary: localRecovery.evaluated.summary,
          fallbackReason: "model_output_rejected",
          attempts
        };
      }
      rewriteIssues = localRecovery.evaluated.qualityIssues.length
        ? localRecovery.evaluated.qualityIssues
        : localRecovery.evaluated.schemaIssues.length
          ? localRecovery.evaluated.schemaIssues
          : rewriteIssues;
      shouldAttemptRepair = localRecovery.evaluated.status === "invalid_json" || localRecovery.evaluated.status === "invalid_shape";
    }
  }

  if (shouldAttemptRepair) {
    const repaired = await requestAndEvaluateSummary(
      provider,
      "repair",
      REPAIR_SYSTEM_PROMPT,
      buildRepairPayload(config, initial.completion.text, initial.evaluated, "initial"),
      config.contextTitle,
      modelCapability
    );
    attempts.push(diagnosticsWithRecoveryKind(repaired.diagnostics, "remote_repair"));
    if (!repaired.completion.ok) {
      return {
        summary: null,
        fallbackReason: "provider_request_failed",
        attempts
      };
    }
    if (repaired.evaluated?.summary) {
      return {
        summary: repaired.evaluated.summary,
        fallbackReason: "model_output_rejected",
        attempts
      };
    }
    rewriteIssues = repaired.evaluated?.qualityIssues.length
      ? repaired.evaluated.qualityIssues
      : repaired.evaluated?.schemaIssues.length
        ? repaired.evaluated.schemaIssues
        : ["repaired response was malformed JSON"];
  }

  const rewritten = await requestRewriteSummary(provider, config, rewriteIssues, modelCapability);
  return {
    ...rewritten,
    attempts: [...attempts, ...rewritten.attempts]
  };
}

function buildFallback(
  cluster: StoryCluster,
  fallbackReason: string,
  attempts: SummaryAttemptDiagnostics[] = []
): SummarizedClusterResult {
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
      fallbackReason,
      attempts: attempts.length > 0 ? attempts : undefined
    }
  };
}

function withModelDiagnostics(summary: SummarizedCluster, attempts: SummaryAttemptDiagnostics[] = []): SummarizedClusterResult {
  return {
    ...summary,
    diagnostics: {
      source: "model",
      fallbackReason: null,
      attempts: attempts.length > 0 ? attempts : undefined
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
    const result = await requestSummary(
      provider,
      {
        payload: clusterPayload,
        systemPrompt: CLUSTER_SYSTEM_PROMPT,
        rewritePrompt: CLUSTER_REWRITE_PROMPT,
        contextTitle: cluster.title,
        sourceText: cluster.items.map((item) => item.contentText).join(" "),
        category: cluster.category
      }
    );
    return result.summary
      ? withModelDiagnostics(result.summary, result.attempts)
      : buildFallback(cluster, result.fallbackReason, result.attempts);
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
    const result = await requestSummary(
      provider,
      {
        payload: articlePayload,
        systemPrompt: SINGLE_ITEM_SYSTEM_PROMPT,
        rewritePrompt: SINGLE_ITEM_REWRITE_PROMPT,
        contextTitle: item.title,
        sourceText: item.contentText,
        category: item.sourceCategory
      }
    );
    if (result.summary) {
      return withModelDiagnostics(result.summary, result.attempts);
    }
    return buildFallback(cluster, result.fallbackReason, result.attempts);
  } catch {
    // Keep the fallback summary when the provider request or recovery flow fails.
    return buildFallback(cluster, "provider_request_failed");
  }
}

export async function summarizeSingleItem(item: RawItem, provider: ProviderConfig | null): Promise<SummarizedCluster> {
  const { diagnostics: _diagnostics, ...summary } = await summarizeSingleItemWithDiagnostics(item, provider);
  return summary;
}

export async function validateProviderConfig(provider: ProviderConfig): Promise<void> {
  const modelCapability = await resolveModelCapability(provider);
  if (modelCapability.capability === "unsupported") {
    throw new Error(modelCapability.reason ?? "Provider model is not a supported text-output chat model.");
  }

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
