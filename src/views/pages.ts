import type {
  ArticleListItem,
  ArticleListResult,
  ArticleQuery,
  DigestEntryRecord,
  DigestKind,
  ArticleSummaryView,
  DigestRecord,
  DigestPreviewRecord,
  SiteStatusSnapshot,
  SourceConfig,
  UserProviderSettingsRecord
} from "../lib/types.js";
import { cleanArticleText, escapeHtml, selectMeaningfulExcerpt } from "../lib/utils/text.js";
import { formatReadableDate, formatReadableDateRange, formatReadableTimestamp } from "../lib/utils/time.js";
import { renderLayout } from "./layout.js";

type ArticleView = "raw" | "digested";

function buildArticleListParams(query: ArticleQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.q.trim()) {
    params.set("q", query.q.trim());
  }
  if (query.source) {
    params.set("source", query.source);
  }
  if (!query.excludeArxiv) {
    params.set("excludeArxiv", "0");
  }
  for (const sourceId of query.excludedSources) {
    params.append("excludeSource", sourceId);
  }
  if (query.category !== "all") {
    params.set("category", query.category);
  }
  if (query.summary !== "all") {
    params.set("summary", query.summary);
  }
  if (query.included !== "all") {
    params.set("included", query.included);
  }
  if (query.layout !== "tiles") {
    params.set("layout", query.layout);
  }
  return params;
}

function buildArticleListUrl(query: ArticleQuery, overrides: Partial<ArticleQuery> = {}): string {
  const next: ArticleQuery = {
    ...query,
    ...overrides
  };
  const params = buildArticleListParams(next);
  const search = params.toString();
  return `${next.path}${search ? `?${search}` : ""}`;
}

function renderArticleQueryInputs(query: ArticleQuery, includePath = true): string {
  return `
    ${includePath ? `<input type="hidden" name="path" value="${escapeHtml(query.path)}" />` : ""}
    <input type="hidden" name="q" value="${escapeHtml(query.q)}" />
    <input type="hidden" name="source" value="${escapeHtml(query.source ?? "")}" />
    <input type="hidden" name="excludeArxiv" value="${query.excludeArxiv ? "1" : "0"}" />
    ${query.excludedSources.map((sourceId) => `<input type="hidden" name="excludeSource" value="${escapeHtml(sourceId)}" />`).join("")}
    <input type="hidden" name="category" value="${escapeHtml(query.category)}" />
    <input type="hidden" name="summary" value="${escapeHtml(query.summary)}" />
    <input type="hidden" name="included" value="${escapeHtml(query.included)}" />
    <input type="hidden" name="layout" value="${escapeHtml(query.layout)}" />
  `;
}

function buildReaderUrl(itemId: number, query: ArticleQuery, view?: ArticleView): string {
  const params = new URLSearchParams();
  if (view) {
    params.set("view", view);
  }
  params.set("returnTo", buildArticleListUrl(query));
  return `/articles/${itemId}?${params.toString()}`;
}

function buildReaderLocation(itemId: number, returnTo: string, view?: ArticleView): string {
  const params = new URLSearchParams();
  if (view) {
    params.set("view", view);
  }
  params.set("returnTo", returnTo);
  return `/articles/${itemId}?${params.toString()}`;
}

function digestPath(kind: DigestKind, date?: string): string {
  const base = kind === "daily" ? "/digests/daily" : "/digests/weekly";
  return date ? `${base}/${date}` : "/digests";
}

function renderKindSwitch(activeKind: DigestKind): string {
  return `
    <div class="layout-switch" role="group" aria-label="Digest frequency">
      <a href="/digests/daily" class="layout-switch__option${activeKind === "daily" ? " layout-switch__option--active" : ""}">Daily</a>
      <a href="/digests/weekly" class="layout-switch__option${activeKind === "weekly" ? " layout-switch__option--active" : ""}">Weekly</a>
    </div>
  `;
}

function renderArchive(archiveDates: string[], activeDate: string | null, kind: DigestKind): string {
  if (archiveDates.length === 0) {
    return "";
  }

  const links = archiveDates
    .map((date) =>
      date === activeDate
        ? `<strong>${escapeHtml(date)}</strong>`
        : `<a href="${escapeHtml(digestPath(kind, date))}">${escapeHtml(date)}</a>`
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

function hasFallbackTag(tags: string[]): boolean {
  return tags.includes("fallback");
}

function isPreviewSummary(summary: ArticleSummaryView | null | undefined): boolean {
  return Boolean(summary && "previewOnly" in summary && summary.previewOnly);
}

function renderDigestBadge(digestDate: string | null): string {
  if (!digestDate) {
    return "";
  }

  return `<span class="digest-badge">In digest ${escapeHtml(digestDate)}</span>`;
}

function renderIcon(kind: "digest" | "raw" | "reader"): string {
  if (kind === "digest") {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M12 3l1.7 4.8L18.5 9l-4.8 1.2L12 15l-1.7-4.8L5.5 9l4.8-1.2z"></path>
        <path d="M19 14l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z"></path>
      </svg>
    `;
  }

  if (kind === "reader") {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M5.5 6.5A2.5 2.5 0 0 1 8 4h10.5v15H8a2.5 2.5 0 0 0-2.5 2.5z"></path>
        <path d="M5.5 6.5V19"></path>
        <path d="M8.5 8.5h7"></path>
        <path d="M8.5 12h7"></path>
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

function renderToggleButton(itemId: number, targetView: ArticleView, query: ArticleQuery): string {
  const label = targetView === "digested" ? "Digest article" : "Show raw article";
  const buttonClass = targetView === "digested" ? "icon-button" : "icon-button icon-button--active";

  return `
    <form hx-post="/articles/${itemId}/toggle" hx-target="#article-card-${itemId}" hx-swap="outerHTML">
      <input type="hidden" name="view" value="${targetView}" />
      <input type="hidden" name="layout" value="${query.layout}" />
      <input type="hidden" name="returnTo" value="${escapeHtml(buildArticleListUrl(query))}" />
      <button type="submit" class="${buttonClass}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">
        ${renderIcon(targetView === "digested" ? "digest" : "raw")}
      </button>
    </form>
  `;
}

function renderReaderLinkButton(itemId: number, query: ArticleQuery): string {
  const readerUrl = buildReaderUrl(itemId, query);
  return `
    <a class="icon-button" href="${escapeHtml(readerUrl)}" aria-label="Read in reader" title="Read in reader">
      ${renderIcon("reader")}
    </a>
  `;
}

function renderLayoutSwitch(query: ArticleQuery): string {
  return `
    <div class="layout-switch" role="group" aria-label="Article layout">
      <a href="${escapeHtml(buildArticleListUrl(query, { layout: "tiles" }))}" class="layout-switch__option${query.layout === "tiles" ? " layout-switch__option--active" : ""}">Tiles</a>
      <a href="${escapeHtml(buildArticleListUrl(query, { layout: "rows" }))}" class="layout-switch__option${query.layout === "rows" ? " layout-switch__option--active" : ""}">Horizontal</a>
    </div>
  `;
}

function renderExcludedSourcePicker(query: ArticleQuery, sources: SourceConfig[]): string {
  const effectiveExcludedSources = query.excludedSources.filter((sourceId) => sourceId !== query.source);
  const selectedCount = effectiveExcludedSources.length;
  const selectedLabel = selectedCount === 0
    ? "No extra sources hidden"
    : `${selectedCount} extra source${selectedCount === 1 ? "" : "s"} hidden`;

  return `
    <fieldset class="filter-field filter-field--excluded">
      <legend class="filter-label">Excluded sources</legend>
      <details class="source-exclusion-dropdown">
        <summary>
          <span>${escapeHtml(selectedLabel)}</span>
        </summary>
        <div class="source-exclusion-menu">
          <p class="field-hint">Use this for temporary source-level noise; arXiv has its own default filter below.</p>
          <div class="source-exclusion-list">
            ${sources.map((source) => {
              const isActiveSource = query.source === source.id;
              const isChecked = effectiveExcludedSources.includes(source.id);
              return `
                <label class="source-exclusion${isActiveSource ? " source-exclusion--disabled" : ""}">
                  <input
                    type="checkbox"
                    name="excludeSource"
                    value="${escapeHtml(source.id)}"
                    ${isChecked ? "checked" : ""}
                    ${isActiveSource ? "disabled" : ""}
                  />
                  <span>${escapeHtml(source.name)}</span>
                </label>
              `;
            }).join("")}
          </div>
        </div>
      </details>
    </fieldset>
  `;
}

function renderFilters(query: ArticleQuery, sources: SourceConfig[], articleList: ArticleListResult): string {
  const clearUrl = buildArticleListUrl({
    ...query,
    q: "",
    source: null,
    excludeArxiv: true,
    excludedSources: [],
    category: "all",
    summary: "all",
    included: "all"
  });

  return `
    <form class="filter-form panel" action="${escapeHtml(query.path)}" method="get">
      <input type="hidden" name="layout" value="${escapeHtml(query.layout)}" />
      <div class="filter-grid">
        <label class="filter-field filter-field--search">
          <span class="filter-label">Search</span>
          <input type="search" name="q" value="${escapeHtml(query.q)}" placeholder="Search titles, raw text, or stored summaries" />
        </label>
        <label class="filter-field">
          <span class="filter-label">Source</span>
          <select name="source">
            <option value="">All sources</option>
            ${sources.map((source) => `<option value="${escapeHtml(source.id)}"${query.source === source.id ? " selected" : ""}>${escapeHtml(source.name)}</option>`).join("")}
          </select>
        </label>
        ${renderExcludedSourcePicker(query, sources)}
        <label class="filter-field">
          <span class="filter-label">Category</span>
          <select name="category">
            <option value="all"${query.category === "all" ? " selected" : ""}>All categories</option>
            <option value="industry"${query.category === "industry" ? " selected" : ""}>Industry</option>
            <option value="research"${query.category === "research" ? " selected" : ""}>Research</option>
          </select>
        </label>
        <label class="filter-field">
          <span class="filter-label">Summary</span>
          <select name="summary">
            <option value="all"${query.summary === "all" ? " selected" : ""}>All articles</option>
            <option value="digested"${query.summary === "digested" ? " selected" : ""}>Digest ready</option>
            <option value="raw"${query.summary === "raw" ? " selected" : ""}>Raw only</option>
          </select>
        </label>
        <label class="filter-field">
          <span class="filter-label">Digest inclusion</span>
          <select name="included">
            <option value="all"${query.included === "all" ? " selected" : ""}>All articles</option>
            <option value="latest_digest"${query.included === "latest_digest" ? " selected" : ""}>In latest digest</option>
            <option value="not_in_latest_digest"${query.included === "not_in_latest_digest" ? " selected" : ""}>Not in latest digest</option>
          </select>
        </label>
        <label class="filter-field filter-field--checkbox">
          <span class="filter-label">Default research filter</span>
          <span class="checkbox-field">
            <input type="hidden" name="excludeArxiv" value="0" />
            <input type="checkbox" name="excludeArxiv" value="1"${query.excludeArxiv ? " checked" : ""} />
            <span>Exclude arXiv by default</span>
          </span>
        </label>
      </div>
      <div class="filter-actions">
        <div class="results-summary">
          <strong>Showing ${articleList.visibleCount}</strong>
          <span class="muted">of ${articleList.totalCount} recent articles</span>
        </div>
        <div class="toolbar__row">
          <button type="submit">Apply filters</button>
          <a class="text-link" href="${escapeHtml(clearUrl)}">Clear filters</a>
        </div>
      </div>
    </form>
  `;
}

function splitIntoReadingParagraphs(value: string): string[] {
  const clean = cleanArticleText(value);
  if (!clean) {
    return [];
  }

  const sentences = clean
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  if (sentences.length === 0) {
    return [clean];
  }

  const paragraphs: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if (current && current.length + sentence.length > 520) {
      paragraphs.push(current);
      current = sentence;
      continue;
    }
    current = current ? `${current} ${sentence}` : sentence;
  }
  if (current) {
    paragraphs.push(current);
  }

  return paragraphs;
}

function renderReaderCopy(item: ArticleListItem, view: ArticleView): string {
  if (view === "digested" && item.summary) {
    const visibleTags = filterVisibleTags(item.summary.tags);
    return `
      <section class="reader-copy">
        ${isPreviewSummary(item.summary) ? "<p class=\"preview-note\"><strong>Preview only.</strong> This summary uses your effective provider settings and is not saved to the shared archive.</p>" : ""}
        <p class="reader-summary">${escapeHtml(item.summary.shortSummary)}</p>
        <p class="muted">${escapeHtml(item.summary.whyItMatters)}</p>
        ${visibleTags.length > 0 ? `<div>${visibleTags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("")}</div>` : ""}
        <div class="reader-copy">
          ${splitIntoReadingParagraphs(item.summary.longSummary).map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("")}
        </div>
      </section>
    `;
  }

  const paragraphs = splitIntoReadingParagraphs(item.contentText);
  if (paragraphs.length === 0) {
    return `<p class="reader-empty">No readable text is stored for this article yet.</p>`;
  }

  return `
    <section class="reader-copy">
      ${paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("")}
    </section>
  `;
}

function renderReaderModeSwitch(item: ArticleListItem, view: ArticleView, returnTo: string): string {
  if (!item.summary) {
    return `<span class="muted">Digest view will appear after a summary is generated.</span>`;
  }

  return `
    <div class="layout-switch" role="group" aria-label="Reader mode">
      <a href="${escapeHtml(buildReaderLocation(item.id, returnTo, "digested"))}" class="layout-switch__option${view === "digested" ? " layout-switch__option--active" : ""}">Digest view</a>
      <a href="${escapeHtml(buildReaderLocation(item.id, returnTo, "raw"))}" class="layout-switch__option${view === "raw" ? " layout-switch__option--active" : ""}">Raw text</a>
    </div>
  `;
}

function renderReaderToggleButton(item: ArticleListItem, view: ArticleView, returnTo: string): string {
  const targetView = view === "digested" ? "raw" : "digested";
  const label = targetView === "digested" ? "Digest article" : "Show raw article";
  const buttonClass = targetView === "digested" ? "icon-button" : "icon-button icon-button--active";

  return `
    <form hx-post="/articles/${item.id}/reader-toggle" hx-target="#reader-panel-${item.id}" hx-swap="outerHTML">
      <input type="hidden" name="view" value="${targetView}" />
      <input type="hidden" name="returnTo" value="${escapeHtml(returnTo)}" />
      <button type="submit" class="${buttonClass}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">
        ${renderIcon(targetView === "digested" ? "digest" : "raw")}
      </button>
    </form>
  `;
}

export function renderArticleCard(
  item: ArticleListItem,
  options: {
    query: ArticleQuery;
    view?: ArticleView;
    errorMessage?: string;
  }
): string {
  const view = options.view === "digested" ? "digested" : "raw";
  const preview = selectMeaningfulExcerpt(item.contentText, item.title, options.query.layout === "rows" ? 520 : 240);
  const title = view === "digested" && item.summary ? item.summary.title : item.title;
  const summary = item.summary;
  const previewOnly = isPreviewSummary(summary);
  const visibleTags = summary ? filterVisibleTags(summary.tags) : [];
  const body = view === "digested" && summary
    ? `
      <div class="article-card__body article-card__body--${options.query.layout}">
        ${previewOnly ? "<p class=\"preview-note\"><strong>Preview only.</strong> This summary was generated with your effective provider settings and was not saved to shared article summaries.</p>" : ""}
        <p class="article-card__lede">${escapeHtml(summary.shortSummary)}</p>
        <p class="muted">${escapeHtml(summary.whyItMatters)}</p>
      </div>
      ${visibleTags.length > 0 ? `<div>${visibleTags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("")}</div>` : ""}
      <details>
        <summary>Expand</summary>
        <p>${escapeHtml(summary.longSummary)}</p>
      </details>
    `
    : `
      <div class="article-card__body article-card__body--${options.query.layout}">
        <p class="article-card__lede">${escapeHtml(preview)}</p>
      </div>
    `;
  const metaLabel = view === "digested" ? (previewOnly ? "Preview digest" : "Digested") : "Article";
  const toggleTargetView = view === "digested" ? "raw" : "digested";
  const readerUrl = buildReaderUrl(item.id, options.query);

  return `
    <article id="article-card-${item.id}" class="article-card article-card--${options.query.layout}${view === "digested" ? " article-card--digested" : ""}">
      <div class="article-card__top">
        <div class="article-card__meta">
          <span class="source-name">${escapeHtml(item.sourceName)}</span>
          <span class="muted">${escapeHtml(formatReadableTimestamp(item.publishedAt))}</span>
          ${renderDigestBadge(item.latestDigestDate)}
        </div>
        <div class="article-card__actions">
          ${renderReaderLinkButton(item.id, options.query)}
          ${renderToggleButton(item.id, toggleTargetView, options.query)}
        </div>
      </div>
      <div class="stack-tight">
        <p class="eyebrow">${metaLabel}</p>
        <h3><a class="source-link" href="${escapeHtml(readerUrl)}">${escapeHtml(title)}</a></h3>
        ${body}
        <div class="article-card__footer">
          ${view === "raw" && summary ? `<span class="muted">${previewOnly ? "Personal preview available" : "Digest ready"}</span>` : ""}
        </div>
        ${options.errorMessage ? `<p class="status-message">${escapeHtml(options.errorMessage)}</p>` : ""}
      </div>
    </article>
  `;
}

export function renderArticlesPanel(options: {
  articleList: ArticleListResult;
  query: ArticleQuery;
  sources: SourceConfig[];
  statusMessage?: string;
}): string {
  return `
    <section id="articles-screen" class="stack">
      <section class="toolbar">
        <div class="toolbar__row">
          <form hx-post="/articles/refresh" hx-target="#articles-screen" hx-swap="outerHTML">
            ${renderArticleQueryInputs(options.query)}
            <button type="submit">Fetch</button>
          </form>
          ${renderLayoutSwitch(options.query)}
          ${renderDigestStatus(options.statusMessage ?? "Fetch the latest items and read them here before deciding what belongs in the digest.", "article-refresh-status")}
        </div>
        ${renderFilters(options.query, options.sources, options.articleList)}
      </section>
      <section class="article-grid article-grid--${options.query.layout}">
        ${options.articleList.items.length > 0
          ? options.articleList.items.map((item) => renderArticleCard(item, { view: "raw", query: options.query })).join("")
          : "<section class=\"panel stack\"><p class=\"muted\">No articles match the current filters yet.</p></section>"}
      </section>
    </section>
  `;
}

export function renderArticlesPage(options: {
  articleList: ArticleListResult;
  query: ArticleQuery;
  sources: SourceConfig[];
  siteStatus: SiteStatusSnapshot;
  statusMessage?: string;
  currentUserId?: string | null;
}): string {
  return renderLayout({
    title: "AI News Digest",
    heading: "All Articles",
    content: renderArticlesPanel({
      articleList: options.articleList,
      query: options.query,
      sources: options.sources,
      statusMessage: options.statusMessage
    }),
    siteStatus: options.siteStatus,
    mainClass: "main--wide",
    currentUserId: options.currentUserId
  });
}

function renderDigestEntry(entry: DigestEntryRecord): string {
  const visibleTags = filterVisibleTags(entry.tags);
  const sourceLinks = entry.sourceLinks
    .map((link) => `<a class="source-link" href="${escapeHtml(link.url)}" target="_blank" rel="noreferrer">${escapeHtml(link.sourceName)}</a>`)
    .join(" · ");

  return `
    <article class="digest-entry stack-tight">
      <div class="digest-entry__header">
        <h3><a class="source-link" href="${escapeHtml(entry.canonicalUrl)}" target="_blank" rel="noreferrer">${escapeHtml(entry.title)}</a></h3>
        ${hasFallbackTag(entry.tags) ? '<span class="quality-badge quality-badge--fallback">Fallback summary</span>' : ""}
      </div>
      <p class="digest-entry__lead">${escapeHtml(entry.shortSummary)}</p>
      <p class="digest-entry__support">${escapeHtml(entry.longSummary)}</p>
      <div class="digest-entry__callout">
        <span class="digest-entry__callout-label">Why it matters</span>
        <p>${escapeHtml(entry.whyItMatters)}</p>
      </div>
      ${visibleTags.length > 0 ? `<div class="digest-entry__tags">${visibleTags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("")}</div>` : ""}
      <div class="digest-entry__sources">
        <span class="muted">Sources</span>
        <span>${sourceLinks}</span>
      </div>
    </article>
  `;
}

function renderDigestEntries(entries: DigestEntryRecord[]): string {
  return entries
    .map((entry) => renderDigestEntry(entry))
    .join("");
}

function renderDigestModeSwitcher(options: {
  digestKind: DigestKind;
  activeMode: "database" | "preview";
  showSwitcher: boolean;
  hasUsableSavedProvider: boolean;
}): string {
  if (!options.showSwitcher) {
    return "";
  }

  return `
    <div class="layout-switch" role="group" aria-label="Digest mode">
      <a href="${options.digestKind === "daily" ? "/digests/daily" : "/digests/weekly"}" class="layout-switch__option${options.activeMode === "database" ? " layout-switch__option--active" : ""}">Database digest</a>
      <form hx-post="/digests/${options.digestKind}/preview" hx-target="#digest-mode-panel" hx-swap="outerHTML">
        <button type="submit" class="layout-switch__option${options.activeMode === "preview" ? " layout-switch__option--active" : ""}" ${options.hasUsableSavedProvider ? "" : "disabled"}>Preview with my model</button>
      </form>
    </div>
  `;
}

function renderPreviewProviderHint(): string {
  return `
    <p class="preview-note">Preview with my model requires saved provider settings. <a href="/settings/provider">Open provider settings</a>.</p>
  `;
}

export function renderDigestModePanel(options: {
  digest: DigestRecord | null;
  digestKind?: DigestKind;
  previewDigest?: DigestPreviewRecord | null;
  activeMode?: "database" | "preview";
  statusMessage?: string;
  showModeSwitcher?: boolean;
  hasUsableSavedProvider?: boolean;
}): string {
  const activeMode = options.activeMode ?? "database";
  const digestKind = options.digestKind ?? options.digest?.digestKind ?? options.previewDigest?.digestKind ?? "daily";
  const showModeSwitcher = options.showModeSwitcher ?? false;
  const hasUsableSavedProvider = options.hasUsableSavedProvider ?? false;
  const modeSwitcher = renderDigestModeSwitcher({
    digestKind,
    activeMode,
    showSwitcher: showModeSwitcher,
    hasUsableSavedProvider
  });
  const previewHint = showModeSwitcher && !hasUsableSavedProvider ? renderPreviewProviderHint() : "";

  if (activeMode === "preview") {
    const preview = options.previewDigest ?? null;
    if (!preview) {
      return `
        <section id="digest-mode-panel" class="panel stack">
          ${modeSwitcher}
          ${previewHint}
          ${options.statusMessage ? `<p class="status-message">${escapeHtml(options.statusMessage)}</p>` : ""}
        </section>
      `;
    }

    return `
      <section id="digest-mode-panel" class="panel stack">
        ${modeSwitcher}
        <div class="stack-tight">
          <h2>${escapeHtml(formatReadableDateRange(preview.periodStart, preview.periodEnd))}</h2>
          <p class="preview-note"><strong>Preview only.</strong> Generated on ${escapeHtml(formatReadableTimestamp(preview.generatedAt))} using the saved user provider. Nothing in this panel was written to the shared archive.</p>
          ${options.statusMessage ? `<p class="status-message">${escapeHtml(options.statusMessage)}</p>` : ""}
        </div>
        <p class="muted">${preview.entryCount} entries</p>
        ${renderDigestEntries(preview.entries)}
      </section>
    `;
  }

  if (options.digest) {
    return `
      <section id="digest-mode-panel" class="panel stack">
        ${modeSwitcher}
        ${previewHint}
        <h2>${escapeHtml(formatReadableDateRange(options.digest.periodStart, options.digest.periodEnd))}</h2>
        <p class="muted">Revision ${options.digest.revision} · ${options.digest.entries.length} entries</p>
        ${renderDigestEntries(options.digest.entries)}
      </section>
    `;
  }

  return `
    <section id="digest-mode-panel" class="panel stack">
      ${modeSwitcher}
      ${previewHint}
      <h2>No digest yet</h2>
      <p class="muted">Run the pipeline once to populate the first digest.</p>
    </section>
  `;
}

export function renderDigestPage(options: {
  digest: DigestRecord | null;
  digestKind?: DigestKind;
  archiveDates: string[];
  siteStatus: SiteStatusSnapshot;
  statusMessage?: string;
  previewDigest?: DigestPreviewRecord | null;
  currentUserId?: string | null;
  showModeSwitcher?: boolean;
  hasUsableSavedProvider?: boolean;
}): string {
  const activeDate = options.digest?.digestDate ?? null;
  const digestKind = options.digestKind ?? options.digest?.digestKind ?? "daily";
  const content = `
    <section class="toolbar">
      <div class="toolbar__row">
        ${renderKindSwitch(digestKind)}
        <form hx-post="/digests/${digestKind}/refresh" hx-target="#digest-refresh-status" hx-swap="outerHTML">
          <button type="submit">Build ${digestKind} digest</button>
        </form>
        ${renderDigestStatus(options.statusMessage ?? "Run the full pipeline only when you need a fresh ranked digest.", "digest-refresh-status")}
      </div>
    </section>
    ${renderDigestModePanel({
      digest: options.digest,
      digestKind,
      previewDigest: options.previewDigest ?? null,
      activeMode: options.previewDigest ? "preview" : "database",
      showModeSwitcher: options.showModeSwitcher ?? false,
      hasUsableSavedProvider: options.hasUsableSavedProvider ?? false
    })}
    ${renderArchive(options.archiveDates, activeDate, digestKind)}
  `;

  return renderLayout({
    title: options.digest ? `AI digest ${options.digest.digestDate}` : "AI digest",
    heading: digestKind === "weekly" ? "Weekly Digest" : "Daily Digest",
    content,
    siteStatus: options.siteStatus,
    currentUserId: options.currentUserId
  });
}

export function renderSourcesPage(options: {
  sources: SourceConfig[];
  siteStatus: SiteStatusSnapshot;
  currentUserId?: string | null;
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
    siteStatus: options.siteStatus,
    currentUserId: options.currentUserId
  });
}

export function renderArticleReaderPage(options: {
  item: ArticleListItem;
  view: ArticleView;
  returnTo: string;
  siteStatus: SiteStatusSnapshot;
  errorMessage?: string;
  currentUserId?: string | null;
}): string {
  return renderLayout({
    title: options.view === "digested" && options.item.summary
      ? options.item.summary.title
      : options.item.title,
    heading: "Article Reader",
    content: renderArticleReaderPanel(options),
    siteStatus: options.siteStatus,
    mainClass: "main--reader",
    currentUserId: options.currentUserId
  });
}

export function renderArticleReaderPanel(options: {
  item: ArticleListItem;
  view: ArticleView;
  returnTo: string;
  errorMessage?: string;
}): string {
  const title = options.view === "digested" && options.item.summary
    ? options.item.summary.title
    : options.item.title;
  const backHref = options.returnTo || "/articles";
  return `
    <article id="reader-panel-${options.item.id}" class="panel reader-panel">
      <div class="reader-toolbar">
        <a class="text-link" href="${escapeHtml(backHref)}">Back to articles</a>
        <div class="reader-toolbar__actions">
          ${renderReaderModeSwitch(options.item, options.view, options.returnTo)}
          ${renderReaderToggleButton(options.item, options.view, options.returnTo)}
        </div>
      </div>
      <div class="reader-meta">
        <span class="source-name">${escapeHtml(options.item.sourceName)}</span>
        <span class="muted">${escapeHtml(formatReadableTimestamp(options.item.publishedAt))}</span>
        ${renderDigestBadge(options.item.latestDigestDate)}
      </div>
      <div class="stack-tight">
        <p class="eyebrow">${options.view === "digested" && options.item.summary ? (isPreviewSummary(options.item.summary) ? "Preview digest" : "Digest view") : "Raw article"}</p>
        <h2 class="reader-heading">
          <a class="reader-heading__link" href="${escapeHtml(options.item.sourceUrl)}" target="_blank" rel="noreferrer">${escapeHtml(title)}</a>
        </h2>
      </div>
      ${renderReaderCopy(options.item, options.view)}
      ${options.errorMessage ? `<p class="status-message">${escapeHtml(options.errorMessage)}</p>` : ""}
    </article>
  `;
}

export function renderProviderSettingsPage(options: {
  currentUserId: string;
  siteStatus: SiteStatusSnapshot;
  settings: UserProviderSettingsRecord | null;
  statusMessage?: string;
  errorMessage?: string;
  savingDisabled: boolean;
  formValues?: {
    baseUrl?: string;
    model?: string;
  };
}): string {
  const baseUrl = options.formValues?.baseUrl ?? options.settings?.displayBaseUrl ?? "";
  const model = options.formValues?.model ?? options.settings?.displayModel ?? "";
  const keyHint = options.settings
    ? `Current saved key ends with ${escapeHtml(options.settings.apiKeyLast4)}. Leave the API key blank to keep it.`
    : "Enter an API key to save a new provider configuration for this reverse-proxy user.";

  return renderLayout({
    title: "Provider settings",
    heading: "Provider Settings",
    siteStatus: options.siteStatus,
    currentUserId: options.currentUserId,
    content: `
      <section class="panel stack">
        <div class="stack-tight">
          <p class="muted">Authenticated as ${escapeHtml(options.currentUserId)}</p>
          <p class="preview-note">Saved settings are encrypted at rest and only apply to explicit digest preview actions you trigger yourself.</p>
          ${options.statusMessage ? `<p>${escapeHtml(options.statusMessage)}</p>` : ""}
          ${options.errorMessage ? `<p class="status-message">${escapeHtml(options.errorMessage)}</p>` : ""}
          ${options.savingDisabled ? "<p class=\"status-message\">Saving is disabled because `USER_PROVIDER_SETTINGS_SECRET` is not configured on the server.</p>" : ""}
        </div>
        <form method="post" action="/settings/provider" class="stack">
          <div class="settings-grid">
            <label class="filter-field filter-field--wide">
              <span class="filter-label">Provider base URL</span>
              <input type="url" name="baseUrl" value="${escapeHtml(baseUrl)}" placeholder="https://openrouter.ai/api/v1" ${options.savingDisabled ? "disabled" : ""} required />
            </label>
            <label class="filter-field">
              <span class="filter-label">Model</span>
              <input type="text" name="model" value="${escapeHtml(model)}" placeholder="openai/gpt-4.1-mini" ${options.savingDisabled ? "disabled" : ""} required />
            </label>
            <label class="filter-field">
              <span class="filter-label">API key</span>
              <input type="password" name="apiKey" value="" placeholder="${options.settings ? "Leave blank to keep the saved key" : "sk-..."}" ${options.savingDisabled ? "disabled" : ""} />
            </label>
          </div>
          <p class="field-hint">${keyHint}</p>
          <div class="settings-actions">
            <button type="submit" ${options.savingDisabled ? "disabled" : ""}>Save provider settings</button>
          </div>
        </form>
        ${options.settings
          ? `
            <form method="post" action="/settings/provider/delete">
              <div class="settings-actions">
                <button type="submit" class="button-link button-link--subtle" ${options.savingDisabled ? "disabled" : ""}>Delete saved settings</button>
                <span class="field-hint">Deleting falls back to the server default provider for future actions.</span>
              </div>
            </form>
          `
          : ""}
      </section>
    `
  });
}

export function renderDigestStatusPartial(message: string): string {
  return renderDigestStatus(message, "digest-refresh-status");
}
