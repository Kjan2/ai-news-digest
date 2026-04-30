import type { JobRunRecord } from "../lib/types.js";
import { escapeHtml } from "../lib/utils/text.js";

function renderJobStatus(lastJobRun: JobRunRecord | null): string {
  if (!lastJobRun) {
    return "";
  }

  return `
    <div class="job-status">
      <span class="muted">Last run:</span>
      <strong>${escapeHtml(lastJobRun.status)}</strong>
      <span class="muted">${escapeHtml(lastJobRun.summary ?? "")}</span>
    </div>
  `;
}

export function renderLayout(options: {
  title: string;
  heading: string;
  content: string;
  lastJobRun: JobRunRecord | null;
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
        }
        * {
          box-sizing: border-box;
        }
        body {
          margin: 0;
          background: var(--bg);
          color: var(--text);
          font-family: "IBM Plex Sans", "Segoe UI", sans-serif;
        }
        main {
          max-width: 1160px;
          margin: 0 auto;
          padding: 24px 16px 40px;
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
          line-height: 1.55;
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
        }
        nav a {
          text-decoration: none;
          color: var(--accent);
          font-weight: 600;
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
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 12px;
        }
        button {
          appearance: none;
          border: 0;
          border-radius: 999px;
          padding: 10px 16px;
          background: var(--accent);
          color: white;
          font: inherit;
          font-weight: 700;
          cursor: pointer;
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
          grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
          gap: 16px;
        }
        .article-card {
          background: var(--panel);
          border: 1px solid var(--line);
          border-radius: 20px;
          padding: 18px;
          min-height: 260px;
        }
        .article-card--digested {
          border-color: #9bcac2;
          background: #f5fcfa;
        }
        .article-card__top,
        .article-card__footer {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 10px;
        }
        .article-card__meta {
          display: grid;
          gap: 4px;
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
        .source-link {
          color: var(--accent);
          text-decoration: none;
        }
        .source-link:hover {
          text-decoration: underline;
        }
        .tag {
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
        .status-message {
          color: var(--warning);
        }
        .job-status {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          margin-bottom: 18px;
        }
        .digest-entry {
          border-top: 1px solid var(--line);
          padding-top: 16px;
        }
        .digest-entry:first-child {
          border-top: 0;
          padding-top: 0;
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
      </style>
    </head>
    <body>
      <main>
        <header class="header">
          <div class="header-title">
            <p class="muted">AI news monitor</p>
            <h1>${escapeHtml(options.heading)}</h1>
          </div>
          <nav>
            <a href="/">Articles</a>
            <a href="/digests">Digest</a>
            <a href="/sources">Sources</a>
          </nav>
        </header>
        ${renderJobStatus(options.lastJobRun)}
        <section class="stack">
          ${options.content}
        </section>
      </main>
    </body>
  </html>`;
}
