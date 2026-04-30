# AI News Digest

Lean VPS-first AI news aggregation service built with Hono, SQLite, curated RSS sources, and a scheduled digest pipeline.

## Features

- Server-rendered digest pages with lightweight HTMX refresh.
- Curated RSS ingestion with article extraction fallback.
- Deterministic dedupe, clustering, and ranking.
- OpenAI-compatible summarization adapter.
- Telegram digest duplication after a changed digest revision.
- SQLite persistence with job run history and daily backups.

## Local setup

```bash
npm install
cp .env.example .env
npm run dev
```

The app now reads `.env` automatically for local `dev`, `start`, `digest`, and `inspect` runs.

Run one digest job manually:

```bash
npm run digest
```

Fetch only raw articles without generating a full digest:

```bash
curl -X POST http://127.0.0.1:3000/api/articles/refresh
```

Then digest a single stored article:

```bash
curl -X POST http://127.0.0.1:3000/api/articles/123/summarize
```

Inspect recent stored data from the terminal:

```bash
npm run inspect
npm run inspect -- --date 2026-04-29 --json
```

JSON endpoints:

- `GET /api/health`
- `GET /api/digests/latest`
- `GET /api/digests/:date`
- `GET /api/sources`
- `GET /api/articles`
- `POST /api/articles/refresh`
- `POST /api/articles/:id/summarize`
- `POST /api/refresh`

## Production shape

- Run the web process with `systemd`.
- Schedule `npm run digest` with the included timer unit.
- Put `nginx` basic auth in front of the app.

See `ops/` for sample units and proxy config.
