import type {
  ArticleListItem,
  DigestRecord,
  JobRunRecord,
  SourceConfig
} from "../lib/types.js";
import { formatReadableDate, formatReadableTimestamp } from "../lib/utils/time.js";
import { escapeHtml, selectMeaningfulExcerpt } from "../lib/utils/text.js";
import { renderLayout } from "./layout.js";

function renderArchive(archiveDates: string[], activeDate: string | null): string {
  if (archiveDates.length === 0) {
    return "";
  }

  const links = archiveDates
    .map((date) =>
      date === activeDate
        ? `<strong>${escapeHtml(date)}</strong>`
        : `<a href="/digest/${escapeHtml(date)}">${escapeHtml(date)}</a>`
    )
    .join(" · ");

  return `<section class="panel stack"><h2>Archive</h2><p>${links}</p></section>`;
}

function renderDigestStatus(message: string, id: string): string {
  return `<div id="${escapeHtml(id)}" class="status-message">${escapeHtml(message)}</div>`;
}

function filterVisibleTags(tags: string[]): string[] {
  return tags.filter((tag) => tag !== "fallback");
}

function renderIcon(kind: "digest" | "raw"): string {
  if (kind === "digest") {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M12 3l1.7 4.8L18.5 9l-4.8 1.2L12 15l-1.7-4.8L5.5 9l4.8-1.2z"></path>
        <path d="M19 14l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z"></path>
      </svg>
    `;
  }

  return `
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M7 4.5h7l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V6A1.5 1.5 0 0 1 7.5 4.5z"></path>
      <path d="M14 4.5V9h4"></path>
      <path d="M9 12.5h6"></path>
      <path d="M9 15.5h6"></path>
    </svg>
  `;
}

function renderToggleButton(itemId: number, targetView: "raw" | "digested"): string {
  const label = targetView === "digested" ? "Digest article" : "Show raw article";
  const buttonClass = targetView === "digested" ? "icon-button" : "icon-button icon-button--active";

  return `
    <form hx-post="/articles/${itemId}/toggle" hx-target="#article-card-${itemId}" hx-swap="outerHTML">
      <input type="hidden" name="view" value="${targetView}" />
      <button type="submit" class="${buttonClass}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">
        ${renderIcon(targetView === "digested" ? "digest" : "raw")}
      </button>
    </form>
  `;
}

export function renderArticleCard(
  item: ArticleListItem,
  options: {
    view?: "raw" | "digested";
    errorMessage?: string;
  } = {}
): string {
  const view = options.view === "digested" ? "digested" : "raw";
  const preview = selectMeaningfulExcerpt(item.contentText, item.title, 240);
  const title = view === "digested" && item.summary ? item.summary.title : item.title;
  const summary = item.summary;
  const visibleTags = summary ? filterVisibleTags(summary.tags) : [];
  const body = view === "digested" && summary
    ? `
      <p>${escapeHtml(summary.shortSummary)}</p>
      <p class="muted">${escapeHtml(summary.whyItMatters)}</p>
      ${visibleTags.length > 0 ? `<div>${visibleTags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("")}</div>` : ""}
      <details>
        <summary>Expand</summary>
        <p>${escapeHtml(summary.longSummary)}</p>
      </details>
    `
    : `
      <p>${escapeHtml(preview)}</p>
    `;
  const metaLabel = view === "digested" ? "Digested" : "Article";
  const toggleTargetView = view === "digested" ? "raw" : "digested";

  return `
    <article id="article-card-${item.id}" class="article-card${view === "digested" ? " article-card--digested" : ""}">
      <div class="article-card__top">
        <div class="article-card__meta">
          <span class="source-name">${escapeHtml(item.sourceName)}</span>
          <span class="muted">${escapeHtml(formatReadableTimestamp(item.publishedAt))}</span>
        </div>
        ${renderToggleButton(item.id, toggleTargetView)}
      </div>
      <div class="stack-tight">
        <p class="eyebrow">${metaLabel}</p>
        <h3><a class="source-link" href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noreferrer">${escapeHtml(title)}</a></h3>
        ${body}
        <div class="article-card__footer">
          <a class="source-link" href="${escapeHtml(item.sourceUrl)}" target="_blank" rel="noreferrer">Open original</a>
          ${view === "raw" && summary ? "<span class=\"muted\">Digest ready</span>" : ""}
        </div>
        ${options.errorMessage ? `<p class="status-message">${escapeHtml(options.errorMessage)}</p>` : ""}
      </div>
    </article>
  `;
}

export function renderArticlesPanel(options: {
  rawItems: ArticleListItem[];
  statusMessage?: string;
}): string {
  return `
    <section id="articles-screen" class="stack">
      <section class="toolbar">
        <form hx-post="/articles/refresh" hx-target="#articles-screen" hx-swap="outerHTML">
          <button type="submit">Fetch</button>
        </form>
        ${renderDigestStatus(options.statusMessage ?? "Fetch the latest items and digest only the articles you choose.", "article-refresh-status")}
      </section>
      <section class="article-grid">
        ${options.rawItems.length > 0
          ? options.rawItems.map((item) => renderArticleCard(item, { view: "raw" })).join("")
          : "<section class=\"panel stack\"><p class=\"muted\">No raw articles are stored yet. Fetch them first.</p></section>"}
      </section>
    </section>
  `;
}

export function renderArticlesPage(options: {
  rawItems: ArticleListItem[];
  lastJobRun: JobRunRecord | null;
  statusMessage?: string;
}): string {
  return renderLayout({
    title: "AI News Digest",
    heading: "All Articles",
    content: renderArticlesPanel({
      rawItems: options.rawItems,
      statusMessage: options.statusMessage
    }),
    lastJobRun: options.lastJobRun
  });
}

function renderDigestEntries(digest: DigestRecord): string {
  return digest.entries
    .map((entry) => {
      const visibleTags = filterVisibleTags(entry.tags);
      return `
      <article class="digest-entry">
        <h3><a class="source-link" href="${escapeHtml(entry.canonicalUrl)}" target="_blank" rel="noreferrer">${escapeHtml(entry.title)}</a></h3>
        <p>${escapeHtml(entry.shortSummary)}</p>
        <p class="muted">${escapeHtml(entry.whyItMatters)}</p>
        ${visibleTags.length > 0 ? `<div>${visibleTags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("")}</div>` : ""}
      </article>
    `;
    })
    .join("");
}

export function renderDigestPage(options: {
  digest: DigestRecord | null;
  archiveDates: string[];
  lastJobRun: JobRunRecord | null;
  statusMessage?: string;
}): string {
  const activeDate = options.digest?.digestDate ?? null;
  const content = `
    <section class="toolbar">
      <form hx-post="/refresh" hx-target="#digest-refresh-status" hx-swap="outerHTML">
        <button type="submit">Build Digest</button>
      </form>
      ${renderDigestStatus(options.statusMessage ?? "Run the full pipeline only when you need the ranked daily digest.", "digest-refresh-status")}
    </section>
    ${options.digest
      ? `
        <section class="panel stack">
          <h2>${escapeHtml(formatReadableDate(options.digest.digestDate))}</h2>
          <p class="muted">Revision ${options.digest.revision} · ${options.digest.entries.length} entries</p>
          ${renderDigestEntries(options.digest)}
        </section>
      `
      : `
        <section class="panel stack">
          <h2>No digest yet</h2>
          <p class="muted">Run the pipeline once to populate the first digest.</p>
        </section>
      `}
    ${renderArchive(options.archiveDates, activeDate)}
  `;

  return renderLayout({
    title: options.digest ? `AI digest ${options.digest.digestDate}` : "AI digest",
    heading: "Daily Digest",
    content,
    lastJobRun: options.lastJobRun
  });
}

export function renderSourcesPage(options: {
  sources: SourceConfig[];
  lastJobRun: JobRunRecord | null;
}): string {
  const items = options.sources
    .map((source) => `
      <li>
        <strong>${escapeHtml(source.name)}</strong>
        <span class="muted">(${escapeHtml(source.category)} · weight ${source.weight})</span>
        <br />
        <a class="source-link" href="${escapeHtml(source.feedUrl)}" target="_blank" rel="noreferrer">${escapeHtml(source.feedUrl)}</a>
      </li>
    `)
    .join("");

  return renderLayout({
    title: "Digest sources",
    heading: "Sources",
    content: `<section class="panel stack"><ul>${items}</ul></section>`,
    lastJobRun: options.lastJobRun
  });
}

export function renderDigestStatusPartial(message: string): string {
  return renderDigestStatus(message, "digest-refresh-status");
}
