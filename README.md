# GPTO Insights API

Internal backend API for fast GPTO dashboard read models.

This service is intentionally separate from the dashboard app. Deploy it as its own Vercel project/service named `gpto-insights-api`, using the same database env vars and an `INTERNAL_API_TOKEN`.

## Required Environment

- `DATABASE_URL` or `DATABASE_URL_UNPOOLED`
- `INTERNAL_API_TOKEN`
- Optional: `ALLOWED_ORIGINS=https://your-dashboard-domain.com`
- Optional: `PORT` defaults to `4011`
- Optional: `DASHBOARD_REFRESH_COOLDOWN_SECONDS` defaults to `300`

On Vercel, set these in Project Settings or with `vercel env add`; do not rely on `.env`. See [docs/vercel-env.md](docs/vercel-env.md).

## Local

```sh
pnpm install
pnpm vercel:env:check
pnpm migrate
PORT=4011 pnpm dev
```

Dashboard proxy env:

```sh
INSIGHTS_API_BASE_URL=http://127.0.0.1:4011
INTERNAL_API_TOKEN=...
```

The GPTO dashboard should call this service only from server-side API proxy routes. Forward these headers:

```txt
Authorization: Bearer ${INTERNAL_API_TOKEN}
Content-Type: application/json
x-gpto-user-id
x-gpto-user-role
x-gpto-tenant-id
```

For local testing, set the same `INTERNAL_API_TOKEN` value in both the dashboard app and this gateway. If a browser ever reaches this service directly, CORS only allows origins listed in `ALLOWED_ORIGINS`; leave it empty for server-to-server only usage.

## API

- `GET /internal/health`
- `GET /v1/dashboard/overview?range=7d&siteId=...&portal=employee`
- `GET /v1/dashboard/module/:moduleKey?range=7d&siteId=...&portal=employee`
- `GET /v1/llm-mentions/overview?siteId=...&days=7&sources=chat_gpt,google_ai_overviews`
- `POST /internal/refresh/dashboard`
- `POST /internal/refresh/llm-mentions`
- `POST /internal/refresh/process`

Normal GET reads do not call DataForSEO and do not scan raw telemetry. They read cached API rows and existing rollup/signal/snapshot tables only.

`GET /v1/dashboard/overview` returns the dashboard contract:

```json
{
  "data": {
    "sites": 0,
    "sitesList": [],
    "telemetry": null,
    "confusion": null,
    "authority": null,
    "schema": null,
    "coverage": null,
    "dashboardIndex": [],
    "llmAiVisibilityIndex": null,
    "executiveSummary": null,
    "journey": null,
    "searchDiagnostics": null,
    "experience": null,
    "aiReadability": null,
    "llmMentions": null
  },
  "freshness": {
    "overview": {
      "generatedAt": null,
      "sourceWatermarkAt": null,
      "expiresAt": null,
      "stale": true
    }
  },
  "generatedAt": null,
  "stale": true,
  "refreshQueued": false
}
```
