import { Hono } from "hono";
import type {
  ArticleInclusionFilter,
  ArticleLayout,
  ArticleQuery,
  ArticleSummaryFilter,
  SourceCategory
} from "../lib/types.js";
import { LockBusyError } from "../lib/utils/lock.js";
import { refreshRawItems, runDigestPipeline } from "../jobs/runDigest.js";
import type { RuntimeContext } from "../lib/runtime.js";
import { summarizeSingleItem } from "../lib/summarizer/openaiCompatible.js";
import {
  renderArticleCard,
  renderArticleReaderPanel,
  renderArticleReaderPage,
  renderArticlesPanel,
  renderArticlesPage,
  renderDigestStatusPartial,
  renderDigestPage,
  renderSourcesPage
} from "../views/pages.js";

function hasLlmConfig(runtime: RuntimeContext): boolean {
  return Boolean(runtime.env.llmBaseUrl && runtime.env.llmApiKey && runtime.env.llmModel);
}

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

function renderArticleIndex(runtime: RuntimeContext, query: ArticleQuery, statusMessage?: string): string {
  return renderArticlesPage({
    articleList: runtime.repo.listArticles(query),
    query,
    sources: runtime.repo.listSources(),
    siteStatus: runtime.repo.getSiteStatus(),
    statusMessage
  });
}

export function createApp(runtime: RuntimeContext): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    const query = parseArticleQueryFromRequest(c.req.url, c.req.path);
    return c.html(renderArticleIndex(runtime, query));
  });

  app.get("/digests", (c) => {
    const digest = runtime.repo.getLatestDigest();
    const archiveDates = runtime.repo.listArchiveDates();
    const siteStatus = runtime.repo.getSiteStatus();
    return c.html(renderDigestPage({ digest, archiveDates, siteStatus }));
  });

  app.get("/digest/:date", (c) => {
    const digest = runtime.repo.getDigestByDate(c.req.param("date"));
    const archiveDates = runtime.repo.listArchiveDates();
    const siteStatus = runtime.repo.getSiteStatus();
    return c.html(renderDigestPage({ digest, archiveDates, siteStatus }));
  });

  app.get("/sources", (c) => {
    return c.html(
      renderSourcesPage({
        sources: runtime.repo.listSources(),
        siteStatus: runtime.repo.getSiteStatus()
      })
    );
  });

  app.get("/articles", (c) => {
    const query = parseArticleQueryFromRequest(c.req.url, c.req.path);
    return c.html(renderArticleIndex(runtime, query));
  });

  app.get("/articles/:id", (c) => {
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
        siteStatus: runtime.repo.getSiteStatus()
      })
    );
  });

  app.post("/refresh", async (c) => {
    try {
      const result = await runDigestPipeline(runtime);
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

    const shouldRefreshFallbackSummary =
      article.summary?.tags.includes("fallback") && hasLlmConfig(runtime);

    if (article.summary && !shouldRefreshFallbackSummary) {
      return c.html(renderArticleCard(article, { view: "digested", query }));
    }

    try {
      const summary = await summarizeSingleItem(article, runtime.env);
      runtime.repo.saveArticleSummary(article.id, summary);
      const updated = runtime.repo.getArticleListItemById(article.id);
      if (!updated) {
        c.status(500);
        return c.html("<div class=\"muted\">Article summary was created but the card could not be reloaded.</div>");
      }
      return c.html(renderArticleCard(updated, { view: "digested", query }));
    } catch {
      c.status(500);
      return c.html(renderArticleCard(article, { view: "raw", query, errorMessage: "Article digest failed. Check server logs." }));
    }
  });

  app.post("/articles/:id/reader-toggle", async (c) => {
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

    const shouldRefreshFallbackSummary =
      article.summary?.tags.includes("fallback") && hasLlmConfig(runtime);

    if (article.summary && !shouldRefreshFallbackSummary) {
      return c.html(renderArticleReaderPanel({ item: article, view: "digested", returnTo }));
    }

    try {
      const summary = await summarizeSingleItem(article, runtime.env);
      runtime.repo.saveArticleSummary(article.id, summary);
      const updated = runtime.repo.getArticleListItemById(article.id);
      if (!updated) {
        c.status(500);
        return c.html("<div class=\"muted\">Article summary was created but the reader could not be reloaded.</div>");
      }
      return c.html(renderArticleReaderPanel({ item: updated, view: "digested", returnTo }));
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
    const item = runtime.repo.getRawItemById(Number(c.req.param("id")));
    if (!item) {
      c.status(404);
      return c.html("<div class=\"muted\">Article not found.</div>");
    }

    const form = await c.req.formData().catch(() => null);
    const query = parseArticleQueryFromReturnTo(
      form ? parseQueryValue(form, "returnTo") : null,
      form ? parseQueryValue(form, "layout") : null
    );

    try {
      const summary = await summarizeSingleItem(item, runtime.env);
      runtime.repo.saveArticleSummary(item.id, summary);
      const updated = runtime.repo.getArticleListItemById(item.id);
      if (!updated) {
        c.status(500);
        return c.html("<div class=\"muted\">Article summary was created but the card could not be reloaded.</div>");
      }
      return c.html(renderArticleCard(updated, { view: "digested", query }));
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
    const digest = runtime.repo.getLatestDigest();
    if (!digest) {
      c.status(404);
      return c.json({ error: "No digest available yet." });
    }
    return c.json(digest);
  });

  app.get("/api/digests/:date", (c) => {
    const digest = runtime.repo.getDigestByDate(c.req.param("date"));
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
      const result = await runDigestPipeline(runtime);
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
    const item = runtime.repo.getRawItemById(Number(c.req.param("id")));
    if (!item) {
      c.status(404);
      return c.json({ error: "Article not found." });
    }
    const summary = await summarizeSingleItem(item, runtime.env);
    runtime.repo.saveArticleSummary(item.id, summary);
    return c.json({
      item: runtime.repo.getArticleListItemById(item.id) ?? item,
      summary
    });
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
