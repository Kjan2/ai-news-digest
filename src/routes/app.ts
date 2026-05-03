import { Hono } from "hono";
import type {
  ArticleInclusionFilter,
  ArticleLayout,
  ArticleListItem,
  ArticleQuery,
  ArticleSummaryFilter,
  DigestKind,
  PreviewArticleSummary,
  ProviderConfig,
  RawItem,
  SourceCategory,
  SummarizedCluster,
  SummarizedClusterResult
} from "../lib/types.js";
import { LockBusyError } from "../lib/utils/lock.js";
import { previewDigest, refreshRawItems, runDigestPipeline } from "../jobs/runDigest.js";
import type { RuntimeContext } from "../lib/runtime.js";
import {
  decryptProviderConfig,
  encryptProviderConfig,
  maskApiKeyLast4,
  normalizeProviderConfig,
  readStoredUserProviderConfig,
  resolveCurrentUserId,
  resolveEffectiveProviderConfig
} from "../lib/providerSettings.js";
import { logFallbackSummaryDiagnostics } from "../lib/summarizer/diagnostics.js";
import { summarizeSingleItemWithDiagnostics, validateProviderConfig } from "../lib/summarizer/openaiCompatible.js";
import {
  renderArticleCard,
  renderArticleReaderPanel,
  renderArticleReaderPage,
  renderArticlesPanel,
  renderArticlesPage,
  renderDigestModePanel,
  renderDigestStatusPartial,
  renderDigestPage,
  renderProviderSettingsPage,
  renderSourcesPage
} from "../views/pages.js";

function sanitizePath(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) {
    return "/articles";
  }
  return value;
}

function sanitizeReturnTo(value: string | null | undefined): string {
  return sanitizePath(value);
}

function parseArticleLayout(value: string | null | undefined): ArticleLayout {
  return value === "rows" ? "rows" : "tiles";
}

function parseCategory(value: string | null | undefined): SourceCategory | "all" {
  return value === "industry" || value === "research" ? value : "all";
}

function parseSummaryFilter(value: string | null | undefined): ArticleSummaryFilter {
  return value === "digested" || value === "raw" ? value : "all";
}

function parseInclusionFilter(value: string | null | undefined): ArticleInclusionFilter {
  return value === "latest_digest" || value === "not_in_latest_digest" ? value : "all";
}

function parseQueryValue(form: FormData, key: string): string | null {
  const value = form.get(key);
  if (typeof value !== "string") {
    return null;
  }
  return value;
}

function parseMultiQueryValue(params: URLSearchParams | FormData, key: string): string[] {
  const values = params instanceof URLSearchParams ? params.getAll(key) : params.getAll(key);
  return values
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter(Boolean);
}

function parseExcludeArxivValue(params: URLSearchParams | FormData): boolean {
  const values = parseMultiQueryValue(params, "excludeArxiv");
  if (values.includes("1")) {
    return true;
  }
  if (values.includes("0")) {
    return false;
  }
  return true;
}

function buildArticleQueryFromParams(params: URLSearchParams | FormData, path: string): ArticleQuery {
  const getValue = (key: string): string | null =>
    params instanceof URLSearchParams ? params.get(key) : parseQueryValue(params, key);

  return {
    q: getValue("q")?.trim() ?? "",
    source: getValue("source")?.trim() || null,
    excludeArxiv: parseExcludeArxivValue(params),
    excludedSources: parseMultiQueryValue(params, "excludeSource"),
    category: parseCategory(getValue("category")),
    summary: parseSummaryFilter(getValue("summary")),
    included: parseInclusionFilter(getValue("included")),
    layout: parseArticleLayout(getValue("layout")),
    path: sanitizePath(path),
    limit: 0
  };
}

function parseArticleQueryFromRequest(requestUrl: string, path: string): ArticleQuery {
  const url = new URL(requestUrl);
  return buildArticleQueryFromParams(url.searchParams, path);
}

function parseArticleQueryFromReturnTo(returnTo: string | null | undefined, layoutOverride?: string | null): ArticleQuery {
  if (!returnTo) {
    return {
      q: "",
      source: null,
      excludeArxiv: true,
      excludedSources: [],
      category: "all",
      summary: "all",
      included: "all",
      layout: parseArticleLayout(layoutOverride),
      path: "/articles",
      limit: 0
    };
  }

  const safeReturnTo = sanitizeReturnTo(returnTo);
  const parsed = new URL(safeReturnTo, "http://localhost");
  const query = buildArticleQueryFromParams(parsed.searchParams, parsed.pathname);
  return {
    ...query,
    layout: layoutOverride ? parseArticleLayout(layoutOverride) : query.layout
  };
}

function parseReaderView(value: string | null | undefined, hasSummary: boolean): "raw" | "digested" {
  if (value === "raw") {
    return "raw";
  }
  if (value === "digested" && hasSummary) {
    return "digested";
  }
  return hasSummary ? "digested" : "raw";
}

function buildReaderLocation(itemId: number, returnTo: string, view: "raw" | "digested"): string {
  const params = new URLSearchParams();
  params.set("view", view);
  params.set("returnTo", returnTo);
  return `/articles/${itemId}?${params.toString()}`;
}

function renderArticleIndex(runtime: RuntimeContext, query: ArticleQuery, currentUserId: string | null, statusMessage?: string): string {
  return renderArticlesPage({
    articleList: runtime.repo.listArticles(query),
    query,
    sources: runtime.repo.listSources(),
    siteStatus: runtime.repo.getSiteStatus(),
    statusMessage,
    currentUserId
  });
}

function resolveRequestUserId(headerValue: string | undefined): string | null {
  return resolveCurrentUserId(headerValue ?? null);
}

function buildPreviewSummary(summary: SummarizedCluster, providerSource: "user" | "global"): PreviewArticleSummary {
  return {
    ...summary,
    previewOnly: true,
    providerSource
  };
}

function buildPreviewArticle(item: ArticleListItem, summary: SummarizedCluster, providerSource: "user" | "global"): ArticleListItem {
  return {
    ...item,
    summary: buildPreviewSummary(summary, providerSource)
  };
}

function stripSummaryDiagnostics(summary: SummarizedClusterResult): SummarizedCluster {
  const { diagnostics: _diagnostics, ...compatibleSummary } = summary;
  return compatibleSummary;
}

function logArticleFallback(item: RawItem, summary: SummarizedClusterResult): void {
  logFallbackSummaryDiagnostics({
    scope: "article",
    title: item.title,
    url: item.canonicalUrl,
    diagnostics: summary.diagnostics
  });
}

async function generateArticleSummary(runtime: RuntimeContext, itemId: number, currentUserId: string | null): Promise<{
  item: ArticleListItem;
  summary: SummarizedCluster;
  previewOnly: boolean;
}> {
  const rawItem = runtime.repo.getRawItemById(itemId);
  const article = runtime.repo.getArticleListItemById(itemId);
  if (!rawItem || !article) {
    throw new Error("Article not found.");
  }

  const effective = resolveEffectiveProviderConfig({
    env: runtime.env,
    repo: runtime.repo,
    currentUserId
  });
  const diagnosticSummary = await summarizeSingleItemWithDiagnostics(rawItem, effective.providerConfig);
  logArticleFallback(rawItem, diagnosticSummary);
  const summary = stripSummaryDiagnostics(diagnosticSummary);

  if (effective.previewOnly) {
    return {
      item: buildPreviewArticle(article, summary, effective.source),
      summary,
      previewOnly: true
    };
  }

  runtime.repo.saveArticleSummary(itemId, summary);
  const updated = runtime.repo.getArticleListItemById(itemId);
  if (!updated) {
    throw new Error("Article summary was created but the article could not be reloaded.");
  }

  return {
    item: updated,
    summary,
    previewOnly: false
  };
}

async function ensureArticleSummary(runtime: RuntimeContext, itemId: number, currentUserId: string | null): Promise<ArticleListItem> {
  const article = runtime.repo.getArticleListItemById(itemId);
  if (!article) {
    throw new Error("Article not found.");
  }

  const effective = resolveEffectiveProviderConfig({
    env: runtime.env,
    repo: runtime.repo,
    currentUserId
  });

  if (effective.previewOnly) {
    const rawItem = runtime.repo.getRawItemById(itemId);
    if (!rawItem) {
      throw new Error("Article not found.");
    }
    const diagnosticSummary = await summarizeSingleItemWithDiagnostics(rawItem, effective.providerConfig);
    logArticleFallback(rawItem, diagnosticSummary);
    const summary = stripSummaryDiagnostics(diagnosticSummary);
    return buildPreviewArticle(article, summary, effective.source);
  }

  const shouldRefreshFallbackSummary =
    article.summary?.tags.includes("fallback") && effective.providerConfig !== null;

  if (article.summary && !shouldRefreshFallbackSummary) {
    return article;
  }

  return (await generateArticleSummary(runtime, itemId, currentUserId)).item;
}

function requireCurrentUser(runtime: RuntimeContext, currentUserId: string | null): string | null {
  if (currentUserId) {
    return currentUserId;
  }

  return null;
}

function hasSavedUserProvider(runtime: RuntimeContext, currentUserId: string | null): boolean {
  if (!currentUserId || !runtime.env.userProviderSettingsSecret) {
    return false;
  }

  const stored = runtime.repo.getStoredUserProviderSettings(currentUserId);
  if (!stored) {
    return false;
  }

  try {
    return readStoredUserProviderConfig(stored, runtime.env.userProviderSettingsSecret) !== null;
  } catch {
    return false;
  }
}

function parseProviderForm(form: FormData, existingProvider: ProviderConfig | null): ProviderConfig {
  const baseUrl = parseQueryValue(form, "baseUrl")?.trim() ?? "";
  const model = parseQueryValue(form, "model")?.trim() ?? "";
  const submittedApiKey = parseQueryValue(form, "apiKey")?.trim() ?? "";
  const apiKey = submittedApiKey || existingProvider?.apiKey || "";

  if (!baseUrl || !model || !apiKey) {
    throw new Error("Provider base URL, model, and API key are required.");
  }

  try {
    return normalizeProviderConfig({
      baseUrl: new URL(baseUrl).toString(),
      model,
      apiKey
    });
  } catch {
    throw new Error("Provider base URL must be a valid absolute URL.");
  }
}

function parseDigestKind(value: string | undefined): DigestKind | null {
  return value === "daily" || value === "weekly" ? value : null;
}

function getDigestKindParam(value: string | undefined): DigestKind {
  return parseDigestKind(value) ?? "daily";
}

export function createApp(runtime: RuntimeContext): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const query = parseArticleQueryFromRequest(c.req.url, c.req.path);
    return c.html(renderArticleIndex(runtime, query, currentUserId));
  });

  app.get("/digests", (c) => {
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const digest = runtime.repo.getLatestDigest("daily");
    const archiveDates = runtime.repo.listArchiveDates("daily");
    const siteStatus = runtime.repo.getSiteStatus();
    return c.html(
      renderDigestPage({
        digest,
        archiveDates,
        siteStatus,
        currentUserId,
        showModeSwitcher: true,
        hasUsableSavedProvider: hasSavedUserProvider(runtime, currentUserId)
      })
    );
  });

  app.get("/digests/:kind", (c) => {
    const kind = parseDigestKind(c.req.param("kind"));
    if (!kind) {
      c.status(404);
      return c.html("<div class=\"muted\">Digest kind not found.</div>");
    }
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const digest = runtime.repo.getLatestDigest(kind);
    const archiveDates = runtime.repo.listArchiveDates(kind);
    const siteStatus = runtime.repo.getSiteStatus();
    return c.html(
      renderDigestPage({
        digest,
        digestKind: kind,
        archiveDates,
        siteStatus,
        currentUserId,
        showModeSwitcher: true,
        hasUsableSavedProvider: hasSavedUserProvider(runtime, currentUserId)
      })
    );
  });

  app.get("/digest/:date", (c) => {
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const digest = runtime.repo.getDigestByDate(c.req.param("date"), "daily");
    const archiveDates = runtime.repo.listArchiveDates("daily");
    const siteStatus = runtime.repo.getSiteStatus();
    return c.html(renderDigestPage({ digest, archiveDates, siteStatus, currentUserId, showModeSwitcher: false }));
  });

  app.get("/digests/:kind/:date", (c) => {
    const kind = parseDigestKind(c.req.param("kind"));
    if (!kind) {
      c.status(404);
      return c.html("<div class=\"muted\">Digest kind not found.</div>");
    }
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const digest = runtime.repo.getDigestByDate(c.req.param("date"), kind);
    const archiveDates = runtime.repo.listArchiveDates(kind);
    const siteStatus = runtime.repo.getSiteStatus();
    return c.html(renderDigestPage({ digest, digestKind: kind, archiveDates, siteStatus, currentUserId, showModeSwitcher: false }));
  });

  app.get("/sources", (c) => {
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    return c.html(
      renderSourcesPage({
        sources: runtime.repo.listSources(),
        siteStatus: runtime.repo.getSiteStatus(),
        currentUserId
      })
    );
  });

  app.get("/settings/provider", (c) => {
    const currentUserId = requireCurrentUser(runtime, resolveRequestUserId(c.req.header("X-Forwarded-User")));
    if (!currentUserId) {
      c.status(400);
      return c.html("<div class=\"muted\">Provider settings require the reverse proxy to send X-Forwarded-User.</div>");
    }

    return c.html(
      renderProviderSettingsPage({
        currentUserId,
        siteStatus: runtime.repo.getSiteStatus(),
        settings: runtime.repo.getStoredUserProviderSettings(currentUserId),
        savingDisabled: !runtime.env.userProviderSettingsSecret
      })
    );
  });

  app.post("/settings/provider", async (c) => {
    const currentUserId = requireCurrentUser(runtime, resolveRequestUserId(c.req.header("X-Forwarded-User")));
    if (!currentUserId) {
      c.status(400);
      return c.html("<div class=\"muted\">Provider settings require the reverse proxy to send X-Forwarded-User.</div>");
    }

    const form = await c.req.formData();
    const stored = runtime.repo.getStoredUserProviderSettings(currentUserId);
    const existingProvider = stored
      ? readStoredUserProviderConfig(stored, runtime.env.userProviderSettingsSecret)
      : null;

    if (!runtime.env.userProviderSettingsSecret) {
      c.status(503);
      return c.html(
        renderProviderSettingsPage({
          currentUserId,
          siteStatus: runtime.repo.getSiteStatus(),
          settings: stored,
          savingDisabled: true,
          errorMessage: "Saving is disabled until USER_PROVIDER_SETTINGS_SECRET is configured.",
          formValues: {
            baseUrl: parseQueryValue(form, "baseUrl") ?? stored?.displayBaseUrl ?? "",
            model: parseQueryValue(form, "model") ?? stored?.displayModel ?? ""
          }
        })
      );
    }

    try {
      const provider = parseProviderForm(form, existingProvider);
      await validateProviderConfig(provider);
      runtime.repo.saveUserProviderSettings({
        userId: currentUserId,
        encryptedPayload: encryptProviderConfig(provider, runtime.env.userProviderSettingsSecret),
        displayBaseUrl: provider.baseUrl,
        displayModel: provider.model,
        apiKeyLast4: maskApiKeyLast4(provider.apiKey),
        validationCheckedAt: new Date().toISOString()
      });

      return c.html(
        renderProviderSettingsPage({
          currentUserId,
          siteStatus: runtime.repo.getSiteStatus(),
          settings: runtime.repo.getStoredUserProviderSettings(currentUserId),
          savingDisabled: false,
          statusMessage: "Provider settings saved and validated."
        })
      );
    } catch (error) {
      c.status(400);
      return c.html(
        renderProviderSettingsPage({
          currentUserId,
          siteStatus: runtime.repo.getSiteStatus(),
          settings: stored,
          savingDisabled: false,
          errorMessage: error instanceof Error ? error.message : "Provider settings could not be saved.",
          formValues: {
            baseUrl: parseQueryValue(form, "baseUrl") ?? stored?.displayBaseUrl ?? "",
            model: parseQueryValue(form, "model") ?? stored?.displayModel ?? ""
          }
        })
      );
    }
  });

  app.post("/settings/provider/delete", async (c) => {
    const currentUserId = requireCurrentUser(runtime, resolveRequestUserId(c.req.header("X-Forwarded-User")));
    if (!currentUserId) {
      c.status(400);
      return c.html("<div class=\"muted\">Provider settings require the reverse proxy to send X-Forwarded-User.</div>");
    }

    if (!runtime.env.userProviderSettingsSecret) {
      c.status(503);
      return c.html(
        renderProviderSettingsPage({
          currentUserId,
          siteStatus: runtime.repo.getSiteStatus(),
          settings: runtime.repo.getStoredUserProviderSettings(currentUserId),
          savingDisabled: true,
          errorMessage: "Deleting is disabled until USER_PROVIDER_SETTINGS_SECRET is configured."
        })
      );
    }

    runtime.repo.deleteUserProviderSettings(currentUserId);
    return c.html(
      renderProviderSettingsPage({
        currentUserId,
        siteStatus: runtime.repo.getSiteStatus(),
        settings: null,
        savingDisabled: false,
        statusMessage: "Saved provider settings were deleted. Future actions now use the server default provider."
      })
    );
  });

  app.get("/articles", (c) => {
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const query = parseArticleQueryFromRequest(c.req.url, c.req.path);
    return c.html(renderArticleIndex(runtime, query, currentUserId));
  });

  app.get("/articles/:id", (c) => {
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const item = runtime.repo.getArticleListItemById(Number(c.req.param("id")));
    if (!item) {
      c.status(404);
      return c.html("<div class=\"muted\">Article not found.</div>");
    }

    const requestUrl = new URL(c.req.url);
    const returnTo = sanitizeReturnTo(requestUrl.searchParams.get("returnTo") ?? "/articles");
    const view = parseReaderView(requestUrl.searchParams.get("view"), Boolean(item.summary));
    return c.html(
      renderArticleReaderPage({
        item,
        view,
        returnTo,
        siteStatus: runtime.repo.getSiteStatus(),
        currentUserId
      })
    );
  });

  app.post("/refresh", async (c) => {
    try {
      const result = await runDigestPipeline(runtime, { kind: "daily" });
      return c.html(renderDigestStatusPartial(result.message));
    } catch (error) {
      if (error instanceof LockBusyError) {
        c.status(409);
        return c.html(renderDigestStatusPartial("Digest run already in progress."));
      }
      c.status(500);
      return c.html(renderDigestStatusPartial("Digest refresh failed. Check server logs."));
    }
  });

  app.post("/digests/preview", async (c) => {
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const digest = runtime.repo.getLatestDigest("daily");
    if (!hasSavedUserProvider(runtime, currentUserId)) {
      return c.html(
        renderDigestModePanel({
          digest,
          activeMode: "database",
          showModeSwitcher: true,
          hasUsableSavedProvider: false
        })
      );
    }

    const effective = resolveEffectiveProviderConfig({
      env: runtime.env,
      repo: runtime.repo,
      currentUserId
    });

    try {
      const preview = await previewDigest(runtime, effective.providerConfig, effective.source, "daily");
      return c.html(
        renderDigestModePanel({
          digest,
          previewDigest: preview,
          activeMode: "preview",
          showModeSwitcher: true,
          hasUsableSavedProvider: true
        })
      );
    } catch (error) {
      if (error instanceof LockBusyError) {
        c.status(409);
        return c.html(
          renderDigestModePanel({
            digest,
            activeMode: "database",
            statusMessage: "Digest preview is unavailable while another job is running.",
            showModeSwitcher: true,
            hasUsableSavedProvider: true
          })
        );
      }
      c.status(500);
      return c.html(
        renderDigestModePanel({
          digest,
          activeMode: "database",
          statusMessage: "Digest preview failed. Check server logs.",
          showModeSwitcher: true,
          hasUsableSavedProvider: true
        })
      );
    }
  });

  app.post("/digests/:kind/preview", async (c) => {
    const kind = getDigestKindParam(c.req.param("kind"));
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const digest = runtime.repo.getLatestDigest(kind);
    if (!hasSavedUserProvider(runtime, currentUserId)) {
      return c.html(
        renderDigestModePanel({
          digest,
          digestKind: kind,
          activeMode: "database",
          showModeSwitcher: true,
          hasUsableSavedProvider: false
        })
      );
    }

    const effective = resolveEffectiveProviderConfig({
      env: runtime.env,
      repo: runtime.repo,
      currentUserId
    });

    try {
      const preview = await previewDigest(runtime, effective.providerConfig, effective.source, kind);
      return c.html(
        renderDigestModePanel({
          digest,
          digestKind: kind,
          previewDigest: preview,
          activeMode: "preview",
          showModeSwitcher: true,
          hasUsableSavedProvider: true
        })
      );
    } catch (error) {
      if (error instanceof LockBusyError) {
        c.status(409);
        return c.html(
          renderDigestModePanel({
            digest,
            digestKind: kind,
            activeMode: "database",
            statusMessage: "Digest preview is unavailable while another job is running.",
            showModeSwitcher: true,
            hasUsableSavedProvider: true
          })
        );
      }
      c.status(500);
      return c.html(
        renderDigestModePanel({
          digest,
          digestKind: kind,
          activeMode: "database",
          statusMessage: "Digest preview failed. Check server logs.",
          showModeSwitcher: true,
          hasUsableSavedProvider: true
        })
      );
    }
  });

  app.post("/digests/:kind/refresh", async (c) => {
    const kind = getDigestKindParam(c.req.param("kind"));
    try {
      const result = await runDigestPipeline(runtime, { kind });
      return c.html(renderDigestStatusPartial(result.message));
    } catch (error) {
      if (error instanceof LockBusyError) {
        c.status(409);
        return c.html(renderDigestStatusPartial("Digest run already in progress."));
      }
      c.status(500);
      return c.html(renderDigestStatusPartial("Digest refresh failed. Check server logs."));
    }
  });

  app.post("/articles/refresh", async (c) => {
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const form = await c.req.formData();
    const query = buildArticleQueryFromParams(form, sanitizePath(parseQueryValue(form, "path")));
    try {
      const result = await refreshRawItems(runtime);
      return c.html(
        renderArticlesPanel({
          articleList: runtime.repo.listArticles(query),
          query,
          sources: runtime.repo.listSources(),
          statusMessage: result.message
        })
      );
    } catch (error) {
      if (error instanceof LockBusyError) {
        c.status(409);
        return c.html(
          renderArticlesPanel({
            articleList: runtime.repo.listArticles(query),
            query,
            sources: runtime.repo.listSources(),
            statusMessage: "Article fetch already in progress."
          })
        );
      }
      c.status(500);
      return c.html(
        renderArticlesPanel({
          articleList: runtime.repo.listArticles(query),
          query,
          sources: runtime.repo.listSources(),
          statusMessage: "Article fetch failed. Check server logs."
        })
      );
    }
  });

  app.post("/articles/:id/toggle", async (c) => {
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const itemId = Number(c.req.param("id"));
    const article = runtime.repo.getArticleListItemById(itemId);
    if (!article) {
      c.status(404);
      return c.html("<div class=\"muted\">Article not found.</div>");
    }

    const form = await c.req.formData();
    const requestedView = parseQueryValue(form, "view") === "raw" ? "raw" : "digested";
    const query = parseArticleQueryFromReturnTo(
      parseQueryValue(form, "returnTo"),
      parseQueryValue(form, "layout")
    );

    if (requestedView === "raw") {
      return c.html(renderArticleCard(article, { view: "raw", query }));
    }

    try {
      const summarized = await ensureArticleSummary(runtime, itemId, currentUserId);
      return c.html(renderArticleCard(summarized, { view: "digested", query }));
    } catch {
      c.status(500);
      return c.html(renderArticleCard(article, { view: "raw", query, errorMessage: "Article digest failed. Check server logs." }));
    }
  });

  app.post("/articles/:id/reader-toggle", async (c) => {
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const itemId = Number(c.req.param("id"));
    const article = runtime.repo.getArticleListItemById(itemId);
    if (!article) {
      c.status(404);
      return c.html("<div class=\"muted\">Article not found.</div>");
    }

    const form = await c.req.formData();
    const requestedView = parseQueryValue(form, "view") === "raw" ? "raw" : "digested";
    const returnTo = sanitizeReturnTo(parseQueryValue(form, "returnTo") ?? "/articles");

    c.header("HX-Push-Url", buildReaderLocation(itemId, returnTo, requestedView));

    if (requestedView === "raw") {
      return c.html(renderArticleReaderPanel({ item: article, view: "raw", returnTo }));
    }

    try {
      const summarized = await ensureArticleSummary(runtime, itemId, currentUserId);
      return c.html(renderArticleReaderPanel({ item: summarized, view: "digested", returnTo }));
    } catch {
      c.status(500);
      return c.html(
        renderArticleReaderPanel({
          item: article,
          view: "raw",
          returnTo,
          errorMessage: "Article digest failed. Check server logs."
        })
      );
    }
  });

  app.post("/articles/:id/summarize", async (c) => {
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const itemId = Number(c.req.param("id"));
    const article = runtime.repo.getArticleListItemById(itemId);
    if (!article) {
      c.status(404);
      return c.html("<div class=\"muted\">Article not found.</div>");
    }

    const form = await c.req.formData().catch(() => null);
    const query = parseArticleQueryFromReturnTo(
      form ? parseQueryValue(form, "returnTo") : null,
      form ? parseQueryValue(form, "layout") : null
    );

    try {
      const summarized = await generateArticleSummary(runtime, itemId, currentUserId);
      return c.html(renderArticleCard(summarized.item, { view: "digested", query }));
    } catch {
      c.status(500);
      return c.html("<div class=\"muted\">Article digest failed. Check server logs.</div>");
    }
  });

  app.get("/health", (c) => {
    return c.json({
      status: "ok",
      sourceCount: runtime.repo.listSources().length,
      latestDigestDate: runtime.repo.getLatestDigest()?.digestDate ?? null,
      lastJobStatus: runtime.repo.getLastJobRun()?.status ?? null
    });
  });

  app.get("/api/digests/latest", (c) => {
    const digest = runtime.repo.getLatestDigest("daily");
    if (!digest) {
      c.status(404);
      return c.json({ error: "No digest available yet." });
    }
    return c.json(digest);
  });

  app.get("/api/digests/:date", (c) => {
    const digest = runtime.repo.getDigestByDate(c.req.param("date"), "daily");
    if (!digest) {
      c.status(404);
      return c.json({ error: "Digest not found for requested date." });
    }
    return c.json(digest);
  });

  app.get("/api/digests/:kind/latest", (c) => {
    const kind = getDigestKindParam(c.req.param("kind"));
    const digest = runtime.repo.getLatestDigest(kind);
    if (!digest) {
      c.status(404);
      return c.json({ error: "No digest available yet." });
    }
    return c.json(digest);
  });

  app.get("/api/digests/:kind/:date", (c) => {
    const kind = getDigestKindParam(c.req.param("kind"));
    const digest = runtime.repo.getDigestByDate(c.req.param("date"), kind);
    if (!digest) {
      c.status(404);
      return c.json({ error: "Digest not found for requested date." });
    }
    return c.json(digest);
  });

  app.get("/api/sources", (c) => {
    return c.json(runtime.repo.listSources());
  });

  app.get("/api/articles", (c) => {
    const query = parseArticleQueryFromRequest(c.req.url, "/articles");
    return c.json(runtime.repo.listArticles(query).items);
  });

  app.post("/api/refresh", async (c) => {
    try {
      const result = await runDigestPipeline(runtime, { kind: "daily" });
      return c.json(result);
    } catch (error) {
      if (error instanceof LockBusyError) {
        c.status(409);
        return c.json({ error: "Digest run already in progress." });
      }
      c.status(500);
      return c.json({ error: "Digest refresh failed." });
    }
  });

  app.post("/api/digests/:kind/refresh", async (c) => {
    const kind = getDigestKindParam(c.req.param("kind"));
    try {
      const result = await runDigestPipeline(runtime, { kind });
      return c.json(result);
    } catch (error) {
      if (error instanceof LockBusyError) {
        c.status(409);
        return c.json({ error: "Digest run already in progress." });
      }
      c.status(500);
      return c.json({ error: "Digest refresh failed." });
    }
  });

  app.post("/api/digests/preview", async (c) => {
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const effective = resolveEffectiveProviderConfig({
      env: runtime.env,
      repo: runtime.repo,
      currentUserId
    });

    try {
      const preview = await previewDigest(runtime, effective.providerConfig, effective.source, "daily");
      return c.json(preview);
    } catch (error) {
      if (error instanceof LockBusyError) {
        c.status(409);
        return c.json({ error: "Digest preview is unavailable while another job is running." });
      }
      c.status(500);
      return c.json({ error: "Digest preview failed." });
    }
  });

  app.post("/api/digests/:kind/preview", async (c) => {
    const kind = getDigestKindParam(c.req.param("kind"));
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const effective = resolveEffectiveProviderConfig({
      env: runtime.env,
      repo: runtime.repo,
      currentUserId
    });

    try {
      const preview = await previewDigest(runtime, effective.providerConfig, effective.source, kind);
      return c.json(preview);
    } catch (error) {
      if (error instanceof LockBusyError) {
        c.status(409);
        return c.json({ error: "Digest preview is unavailable while another job is running." });
      }
      c.status(500);
      return c.json({ error: "Digest preview failed." });
    }
  });

  app.post("/api/articles/refresh", async (c) => {
    try {
      const result = await refreshRawItems(runtime);
      return c.json(result);
    } catch (error) {
      if (error instanceof LockBusyError) {
        c.status(409);
        return c.json({ error: "Article fetch already in progress." });
      }
      c.status(500);
      return c.json({ error: "Article fetch failed." });
    }
  });

  app.post("/api/articles/:id/summarize", async (c) => {
    const currentUserId = resolveRequestUserId(c.req.header("X-Forwarded-User"));
    const itemId = Number(c.req.param("id"));
    const article = runtime.repo.getArticleListItemById(itemId);
    if (!article) {
      c.status(404);
      return c.json({ error: "Article not found." });
    }

    try {
      const summarized = await generateArticleSummary(runtime, itemId, currentUserId);
      return c.json({
        item: summarized.item,
        summary: summarized.summary,
        previewOnly: summarized.previewOnly
      });
    } catch {
      c.status(500);
      return c.json({ error: "Article digest failed." });
    }
  });

  app.get("/api/health", (c) => {
    return c.json({
      status: "ok",
      sourceCount: runtime.repo.listSources().length,
      latestDigestDate: runtime.repo.getLatestDigest()?.digestDate ?? null,
      lastJobStatus: runtime.repo.getLastJobRun()?.status ?? null
    });
  });

  return app;
}
