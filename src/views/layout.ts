import type { SiteStatusSnapshot } from "../lib/types.js";
import { formatReadableTimestamp } from "../lib/utils/time.js";
import { escapeHtml } from "../lib/utils/text.js";

function renderTimestamp(value: string | null): string {
  return value ? escapeHtml(formatReadableTimestamp(value)) : "Not yet";
}

function renderSiteStatus(siteStatus: SiteStatusSnapshot): string {
  const lastJobRun = siteStatus.lastJobRun;
  const lastRunSummary = lastJobRun
    ? `
      <div class="status-pill status-pill--summary">
        <span class="muted">Last run</span>
        <strong>${escapeHtml(lastJobRun.status)}</strong>
        ${lastJobRun.summary ? `<span class="muted">${escapeHtml(lastJobRun.summary)}</span>` : ""}
      </div>
    `
    : "";

  return `
    <section class="status-strip panel stack-tight">
      <div class="status-strip__grid">
        <div class="status-pill">
          <span class="muted">Last good fetch</span>
          <strong>${renderTimestamp(siteStatus.lastSuccessfulFetchAt)}</strong>
        </div>
        <div class="status-pill">
          <span class="muted">Last good digest</span>
          <strong>${renderTimestamp(siteStatus.lastSuccessfulDigestAt)}</strong>
        </div>
        ${lastRunSummary}
      </div>
      ${siteStatus.latestFetchWarning ? `<p class="status-warning">${escapeHtml(siteStatus.latestFetchWarning)}</p>` : ""}
    </section>
  `;
}

export function renderLayout(options: {
  title: string;
  heading: string;
  content: string;
  siteStatus: SiteStatusSnapshot;
  mainClass?: string;
  currentUserId?: string | null;
}): string {
  return `<!DOCTYPE html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>${escapeHtml(options.title)}</title>
      <script src="https://unpkg.com/htmx.org@2.0.4"></script>
      <style>
        :root {
          color-scheme: light;
          --bg: #f4f1eb;
          --panel: #fffdf9;
          --line: #ddd4c5;
          --text: #1f1b16;
          --muted: #766e61;
          --accent: #0f766e;
          --accent-soft: #dcefeb;
          --warning: #9a5f18;
          --warning-soft: #fff1df;
        }
        * {
          box-sizing: border-box;
        }
        body {
          margin: 0;
          background:
            radial-gradient(circle at top left, rgba(15, 118, 110, 0.08), transparent 28%),
            linear-gradient(180deg, #f7f3ed 0%, var(--bg) 100%);
          color: var(--text);
          font-family: "IBM Plex Sans", "Segoe UI", sans-serif;
        }
        main {
          max-width: 1160px;
          margin: 0 auto;
          padding: 24px 16px 40px;
        }
        .main--wide {
          max-width: none;
        }
        .main--reader {
          max-width: 960px;
        }
        a {
          color: inherit;
        }
        h1, h2, h3 {
          margin: 0;
          font-family: "IBM Plex Serif", Georgia, serif;
        }
        p {
          margin: 0;
          line-height: 1.6;
        }
        .header {
          display: flex;
          flex-wrap: wrap;
          align-items: end;
          justify-content: space-between;
          gap: 12px;
          margin-bottom: 18px;
        }
        .header-title {
          display: grid;
          gap: 6px;
        }
        nav {
          display: flex;
          gap: 10px;
          flex-wrap: wrap;
          align-items: center;
        }
        nav a {
          text-decoration: none;
          color: var(--accent);
          font-weight: 600;
        }
        .nav-user {
          color: var(--muted);
          font-size: 0.9rem;
        }
        .muted {
          color: var(--muted);
        }
        .panel {
          background: var(--panel);
          border: 1px solid var(--line);
          border-radius: 18px;
          padding: 18px;
        }
        .stack {
          display: grid;
          gap: 16px;
        }
        .stack-tight {
          display: grid;
          gap: 10px;
        }
        .toolbar {
          display: grid;
          gap: 12px;
        }
        .toolbar__row {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 12px;
        }
        .layout-switch {
          display: inline-flex;
          flex-wrap: wrap;
          gap: 6px;
          padding: 4px;
          border: 1px solid var(--line);
          border-radius: 999px;
          background: var(--panel);
        }
        .layout-switch__option {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-height: 38px;
          padding: 0 14px;
          border: 0;
          border-radius: 999px;
          background: transparent;
          color: var(--muted);
          text-decoration: none;
          font-weight: 700;
          cursor: pointer;
        }
        .layout-switch__option--active {
          background: var(--accent-soft);
          color: var(--accent);
        }
        form {
          margin: 0;
        }
        fieldset {
          margin: 0;
          padding: 0;
          border: 0;
          min-width: 0;
        }
        .filter-form {
          display: grid;
          gap: 12px;
        }
        .filter-grid,
        .settings-grid {
          display: grid;
          gap: 12px;
          grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
        }
        .filter-field {
          display: grid;
          gap: 6px;
        }
        .filter-field--search,
        .filter-field--wide {
          grid-column: 1 / -1;
        }
        .filter-label {
          font-size: 0.82rem;
          font-weight: 700;
          letter-spacing: 0.04em;
          text-transform: uppercase;
          color: var(--muted);
        }
        input[type="search"],
        input[type="text"],
        input[type="url"],
        input[type="password"],
        select {
          width: 100%;
          min-height: 42px;
          border: 1px solid var(--line);
          border-radius: 12px;
          background: white;
          color: var(--text);
          padding: 0 12px;
          font: inherit;
        }
        select[multiple] {
          min-height: 132px;
          padding: 10px 12px;
        }
        .filter-field--checkbox {
          align-content: end;
        }
        .source-exclusion-dropdown {
          position: relative;
        }
        .source-exclusion-dropdown summary {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          width: 100%;
          min-height: 42px;
          border: 1px solid var(--line);
          border-radius: 12px;
          background: white;
          color: var(--text);
          padding: 0 12px;
          font: inherit;
          cursor: pointer;
          list-style: none;
        }
        .source-exclusion-dropdown summary::-webkit-details-marker {
          display: none;
        }
        .source-exclusion-dropdown summary::after {
          content: "";
          width: 8px;
          height: 8px;
          border-right: 2px solid var(--muted);
          border-bottom: 2px solid var(--muted);
          transform: rotate(45deg) translateY(-2px);
          flex-shrink: 0;
        }
        .source-exclusion-dropdown[open] summary::after {
          transform: rotate(225deg) translateY(-2px);
        }
        .source-exclusion-menu {
          position: absolute;
          z-index: 20;
          top: calc(100% + 6px);
          left: 0;
          right: 0;
          display: grid;
          gap: 8px;
          min-width: min(360px, calc(100vw - 32px));
          padding: 12px;
          border: 1px solid var(--line);
          border-radius: 14px;
          background: var(--panel);
          box-shadow: 0 16px 36px rgba(31, 27, 22, 0.14);
        }
        .source-exclusion-list {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          max-height: 150px;
          overflow: auto;
        }
        .source-exclusion {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          min-height: 34px;
          padding: 6px 10px;
          border: 1px solid var(--line);
          border-radius: 999px;
          background: white;
          color: var(--text);
          cursor: pointer;
          user-select: none;
        }
        .source-exclusion:has(input:checked) {
          border-color: #9bcac2;
          background: var(--accent-soft);
          color: var(--accent);
          font-weight: 700;
        }
        .source-exclusion--disabled {
          opacity: 0.55;
          cursor: not-allowed;
        }
        .source-exclusion input {
          width: 16px;
          height: 16px;
          margin: 0;
          accent-color: var(--accent);
        }
        .checkbox-field {
          display: inline-flex;
          align-items: center;
          gap: 10px;
          min-height: 42px;
          padding: 0 2px;
        }
        .checkbox-field input[type="checkbox"] {
          width: 18px;
          height: 18px;
          margin: 0;
        }
        .filter-actions,
        .settings-actions {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
        }
        .results-summary {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 10px;
        }
        button,
        .button-link {
          appearance: none;
          border: 0;
          border-radius: 999px;
          padding: 10px 16px;
          background: var(--accent);
          color: white;
          font: inherit;
          font-weight: 700;
          cursor: pointer;
          text-decoration: none;
        }
        .button-link--subtle {
          background: var(--accent-soft);
          color: var(--accent);
        }
        button[disabled],
        input[disabled] {
          opacity: 0.6;
          cursor: not-allowed;
        }
        .icon-button {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 42px;
          height: 42px;
          padding: 0;
          background: white;
          color: var(--accent);
          border: 1px solid var(--line);
          border-radius: 50%;
          text-decoration: none;
          flex-shrink: 0;
        }
        .icon-button--active {
          background: var(--accent-soft);
        }
        .icon-button svg {
          width: 18px;
          height: 18px;
          stroke: currentColor;
          fill: none;
          stroke-width: 1.8;
          stroke-linecap: round;
          stroke-linejoin: round;
        }
        .article-grid {
          display: grid;
          gap: 16px;
        }
        .article-grid--tiles {
          grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
        }
        .article-grid--rows {
          grid-template-columns: 1fr;
        }
        .article-card {
          background: var(--panel);
          border: 1px solid var(--line);
          border-radius: 20px;
          padding: 18px;
          min-height: 260px;
        }
        .article-grid--tiles .article-card {
          height: 100%;
        }
        .article-grid--rows .article-card {
          display: grid;
          grid-template-columns: minmax(200px, 240px) minmax(0, 1fr);
          gap: 24px 32px;
          align-items: start;
          min-height: auto;
          padding: 24px;
        }
        .article-card--digested {
          border-color: #9bcac2;
          background: #f5fcfa;
        }
        .article-card__top,
        .article-card__footer,
        .reader-toolbar {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 10px;
          flex-wrap: wrap;
        }
        .reader-toolbar__actions {
          display: flex;
          align-items: center;
          gap: 10px;
          flex-wrap: wrap;
          justify-content: flex-end;
        }
        .article-card__meta,
        .reader-meta {
          display: grid;
          gap: 6px;
        }
        .article-card__actions {
          display: flex;
          align-items: center;
          gap: 10px;
          flex-wrap: wrap;
        }
        .article-grid--rows .article-card__top {
          display: grid;
          justify-content: stretch;
          align-content: start;
        }
        .article-grid--rows .article-card__footer {
          margin-top: 8px;
        }
        .article-card__body,
        .reader-copy {
          display: grid;
          gap: 10px;
        }
        .article-card__lede {
          font-size: 1rem;
          line-height: 1.7;
        }
        .article-card--rows .stack-tight {
          gap: 14px;
          max-width: 78ch;
        }
        .article-card--rows h3 {
          font-size: 1.55rem;
          line-height: 1.2;
        }
        .article-card--rows .article-card__lede {
          font-size: 1.08rem;
          line-height: 1.8;
        }
        .article-card--rows details p {
          max-width: 78ch;
          line-height: 1.75;
        }
        .source-name {
          font-size: 0.84rem;
          text-transform: uppercase;
          letter-spacing: 0.08em;
          color: var(--muted);
          font-weight: 700;
        }
        .eyebrow {
          color: var(--warning);
          text-transform: uppercase;
          letter-spacing: 0.08em;
          font-size: 0.78rem;
          font-weight: 700;
        }
        .source-link,
        .text-link {
          color: var(--accent);
          text-decoration: none;
        }
        .source-link:hover,
        .text-link:hover {
          text-decoration: underline;
        }
        .tag,
        .digest-badge,
        .quality-badge {
          display: inline-flex;
          align-items: center;
          margin-right: 8px;
          margin-bottom: 8px;
          padding: 4px 10px;
          border-radius: 999px;
          background: var(--accent-soft);
          color: var(--accent);
          font-size: 0.82rem;
          font-weight: 700;
        }
        .digest-badge {
          background: #e7f1ff;
          color: #1e5aa8;
        }
        .quality-badge--fallback {
          margin-right: 0;
          margin-bottom: 0;
          background: var(--warning-soft);
          color: var(--warning);
        }
        .status-message {
          color: var(--warning);
        }
        .preview-note,
        .field-hint {
          color: var(--muted);
          font-size: 0.95rem;
        }
        .preview-note strong {
          color: var(--warning);
        }
        .status-strip {
          margin-bottom: 18px;
        }
        .status-strip__grid {
          display: grid;
          gap: 12px;
          grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
        }
        .status-pill {
          display: grid;
          gap: 4px;
          padding: 12px 14px;
          border-radius: 14px;
          background: rgba(255, 255, 255, 0.65);
          border: 1px solid rgba(221, 212, 197, 0.9);
        }
        .status-pill--summary {
          grid-column: span 2;
        }
        .status-warning {
          padding: 12px 14px;
          border-radius: 14px;
          background: var(--warning-soft);
          color: var(--warning);
        }
        .digest-entry {
          border-top: 1px solid var(--line);
          padding-top: 16px;
        }
        .digest-entry:first-child {
          border-top: 0;
          padding-top: 0;
        }
        .digest-entry__sources {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          align-items: center;
        }
        .digest-entry__header {
          display: flex;
          justify-content: space-between;
          align-items: start;
          gap: 12px;
          flex-wrap: wrap;
        }
        .digest-entry__lead {
          font-size: 1.02rem;
          line-height: 1.75;
          max-width: 72ch;
        }
        .digest-entry__support {
          max-width: 76ch;
          color: var(--text);
        }
        .digest-entry__callout {
          display: grid;
          gap: 4px;
          padding: 12px 14px;
          border-radius: 14px;
          background: rgba(15, 118, 110, 0.08);
          border: 1px solid rgba(15, 118, 110, 0.18);
          max-width: 76ch;
        }
        .digest-entry__callout-label {
          color: var(--accent);
          font-size: 0.8rem;
          font-weight: 700;
          letter-spacing: 0.06em;
          text-transform: uppercase;
        }
        .digest-entry__tags {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
        }
        details {
          margin-top: 2px;
        }
        summary {
          cursor: pointer;
          color: var(--accent);
          font-weight: 600;
        }
        ul {
          margin: 0;
          padding-left: 18px;
        }
        .reader-panel {
          display: grid;
          gap: 18px;
          padding: 28px;
        }
        .reader-heading {
          font-size: clamp(2rem, 4vw, 3rem);
          line-height: 1.08;
        }
        .reader-heading__link {
          color: inherit;
          text-decoration: none;
        }
        .reader-heading__link:hover {
          color: var(--accent);
          text-decoration: underline;
        }
        .reader-copy p {
          font-size: 1.08rem;
          line-height: 1.9;
          max-width: 72ch;
        }
        .reader-summary {
          font-size: 1.16rem;
          line-height: 1.8;
          max-width: 64ch;
        }
        .reader-empty {
          color: var(--muted);
        }
        @media (max-width: 900px) {
          .status-pill--summary {
            grid-column: auto;
          }
        }
        @media (max-width: 720px) {
          .article-grid--rows .article-card {
            grid-template-columns: 1fr;
            gap: 16px;
          }
          .reader-panel {
            padding: 20px;
          }
          .reader-copy p {
            font-size: 1rem;
          }
        }
      </style>
    </head>
    <body>
      <main${options.mainClass ? ` class="${escapeHtml(options.mainClass)}"` : ""}>
        <div class="header">
          <div class="header-title">
            <h1>${escapeHtml(options.heading)}</h1>
          </div>
          <nav>
            <a href="/">Articles</a>
            <a href="/digests">Digests</a>
            <a href="/sources">Sources</a>
            ${options.currentUserId ? `<a href="/settings/provider">Provider settings</a>` : ""}
            ${options.currentUserId ? `<span class="nav-user">${escapeHtml(options.currentUserId)}</span>` : ""}
          </nav>
        </div>
        ${renderSiteStatus(options.siteStatus)}
        ${options.content}
      </main>
    </body>
  </html>`;
}
