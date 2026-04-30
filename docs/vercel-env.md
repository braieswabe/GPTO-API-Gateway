# Vercel Environment Setup

This project must not rely on committed `.env` secrets in production. Configure the Vercel project environment variables instead.

## Required Variables

- `DATABASE_URL`
- `INTERNAL_API_TOKEN`

## Recommended Variables

- `ALLOWED_ORIGINS=https://your-dashboard-domain.com`
- `DASHBOARD_REFRESH_COOLDOWN_SECONDS=300`

## Link And Pull

```sh
vercel link --yes --project gpto-api-gateway
vercel env pull .env.local --yes --environment=production
pnpm vercel:env:check
```

## Add Variables

Use Vercel Dashboard or CLI. Prefer sensitive vars for secrets:

```sh
printf '%s' 'postgresql://...' | vercel env add DATABASE_URL production --sensitive
printf '%s' 'long-random-token' | vercel env add INTERNAL_API_TOKEN production --sensitive
printf '%s' 'https://your-dashboard-domain.com' | vercel env add ALLOWED_ORIGINS production
printf '%s' '300' | vercel env add DASHBOARD_REFRESH_COOLDOWN_SECONDS production
```

Repeat for `preview` if preview deployments should access a preview database.

## After Updating

Redeploy the project after adding or changing environment variables.

```sh
vercel --prod
```
