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
npm run digest:weekly
```

Fetch only raw articles without generating a full digest:

```bash
curl -X POST http://127.0.0.1:3000/api/articles/refresh
```

Then digest a single stored article:

```bash
curl -X POST http://127.0.0.1:3000/api/articles/123/summarize
```

Preview a full digest without writing shared archive/history rows:

```bash
curl -X POST http://127.0.0.1:3000/api/digests/preview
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
- `GET /api/digests/daily/latest`
- `GET /api/digests/weekly/latest`
- `GET /api/digests/daily/:date`
- `GET /api/digests/weekly/:date`
- `GET /api/sources`
- `GET /api/articles`
- `POST /api/articles/refresh`
- `POST /api/articles/:id/summarize`
- `POST /api/digests/preview`
- `POST /api/digests/daily/preview`
- `POST /api/digests/weekly/preview`
- `POST /api/refresh`
- `POST /api/digests/daily/refresh`
- `POST /api/digests/weekly/refresh`

## Production shape

- Run the web process with `systemd`.
- Schedule `npm run digest` and `npm run digest:weekly` with the included timer units.
- Put `nginx` basic auth in front of the app and forward `X-Forwarded-User: $remote_user`.
- Configure `USER_PROVIDER_SETTINGS_SECRET` if you want authenticated reverse-proxy users to save encrypted per-user OpenAI-compatible provider settings.

Per-user provider settings:

- The app treats the reverse-proxy username from `X-Forwarded-User` as the user identity. No app-native login is added.
- Saved user settings store `baseUrl`, `apiKey`, and `model` encrypted in SQLite. Clear-text metadata is limited to display values and key suffixes.
- User-triggered article summaries and digest previews use the saved user provider when present and return preview-only results.
- Scheduled/shared digests still use the global `LLM_*` server settings only.

See `ops/` for sample units and proxy config.
