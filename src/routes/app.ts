import { Hono } from "hono";
import { LockBusyError } from "../lib/utils/lock.js";
import { refreshRawItems, runDigestPipeline } from "../jobs/runDigest.js";
import type { RuntimeContext } from "../lib/runtime.js";
import { summarizeSingleItem } from "../lib/summarizer/openaiCompatible.js";
import {
  renderArticleCard,
  renderArticlesPanel,
  renderArticlesPage,
  renderDigestStatusPartial,
  renderDigestPage,
  renderSourcesPage
} from "../views/pages.js";

function hasLlmConfig(runtime: RuntimeContext): boolean {
  return Boolean(runtime.env.llmBaseUrl && runtime.env.llmApiKey && runtime.env.llmModel);
}

export function createApp(runtime: RuntimeContext): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    return c.html(
      renderArticlesPage({
        rawItems: runtime.repo.listRecentRawItems(),
        lastJobRun: runtime.repo.getLastJobRun()
      })
    );
  });

  app.get("/digests", (c) => {
    const digest = runtime.repo.getLatestDigest();
    const archiveDates = runtime.repo.listArchiveDates();
    const lastJobRun = runtime.repo.getLastJobRun();
    return c.html(renderDigestPage({ digest, archiveDates, lastJobRun }));
  });

  app.get("/digest/:date", (c) => {
    const digest = runtime.repo.getDigestByDate(c.req.param("date"));
    const archiveDates = runtime.repo.listArchiveDates();
    const lastJobRun = runtime.repo.getLastJobRun();
    return c.html(renderDigestPage({ digest, archiveDates, lastJobRun }));
  });

  app.get("/sources", (c) => {
    return c.html(
      renderSourcesPage({
        sources: runtime.repo.listSources(),
        lastJobRun: runtime.repo.getLastJobRun()
      })
    );
  });

  app.get("/articles", (c) => {
    return c.html(
      renderArticlesPage({
        rawItems: runtime.repo.listRecentRawItems(),
        lastJobRun: runtime.repo.getLastJobRun()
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
    try {
      const result = await refreshRawItems(runtime);
      return c.html(
        renderArticlesPanel({
          rawItems: runtime.repo.listRecentRawItems(),
          statusMessage: result.message
        })
      );
    } catch (error) {
      if (error instanceof LockBusyError) {
        c.status(409);
        return c.html(
          renderArticlesPanel({
            rawItems: runtime.repo.listRecentRawItems(),
            statusMessage: "Article fetch already in progress."
          })
        );
      }
      c.status(500);
      return c.html(
        renderArticlesPanel({
          rawItems: runtime.repo.listRecentRawItems(),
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
    const requestedView = form.get("view") === "raw" ? "raw" : "digested";

    if (requestedView === "raw") {
      return c.html(renderArticleCard(article, { view: "raw" }));
    }

    const shouldRefreshFallbackSummary =
      article.summary?.tags.includes("fallback") && hasLlmConfig(runtime);

    if (article.summary && !shouldRefreshFallbackSummary) {
      return c.html(renderArticleCard(article, { view: "digested" }));
    }

    try {
      const summary = await summarizeSingleItem(article, runtime.env);
      runtime.repo.saveArticleSummary(article.id, summary);
      const updated = runtime.repo.getArticleListItemById(article.id);
      if (!updated) {
        c.status(500);
        return c.html("<div class=\"muted\">Article summary was created but the card could not be reloaded.</div>");
      }
      return c.html(renderArticleCard(updated, { view: "digested" }));
    } catch {
      c.status(500);
      return c.html(renderArticleCard(article, { view: "raw", errorMessage: "Article digest failed. Check server logs." }));
    }
  });

  app.post("/articles/:id/summarize", async (c) => {
    const item = runtime.repo.getRawItemById(Number(c.req.param("id")));
    if (!item) {
      c.status(404);
      return c.html("<div class=\"muted\">Article not found.</div>");
    }
    try {
      const summary = await summarizeSingleItem(item, runtime.env);
      runtime.repo.saveArticleSummary(item.id, summary);
      const updated = runtime.repo.getArticleListItemById(item.id);
      if (!updated) {
        c.status(500);
        return c.html("<div class=\"muted\">Article summary was created but the card could not be reloaded.</div>");
      }
      return c.html(renderArticleCard(updated, { view: "digested" }));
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
    return c.json(runtime.repo.listRecentRawItems());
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
