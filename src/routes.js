import { requireInternalAuth, getUserContext, assertSiteAccess } from './access.js';
import { buildCacheIdentity, getCacheRow, isCacheStale, serializeCacheRow, upsertCacheRow } from './cache.js';
import { claimRefreshJobs, completeRefreshJob, enqueueRefreshJob } from './jobs.js';
import { buildDashboardOverview, buildLlmMentionsOverview, buildModule } from './builders.js';
import { DASHBOARD_MODULES, normalizePortal, normalizeRange, ttlForModule } from './types.js';
import { readJson } from './http.js';

function requireAuthOrThrow(request) {
  const auth = requireInternalAuth(request);
  if (!auth.ok) {
    const error = new Error(auth.error);
    error.statusCode = auth.status;
    throw error;
  }
}

function cacheMetadata(row) {
  const serialized = serializeCacheRow(row);
  return serialized?.metadata || {
    status: 'missing',
    generatedAt: null,
    sourceWatermarkAt: null,
    expiresAt: null,
    stale: true,
    error: null,
  };
}

function emptyDashboardOverview() {
  return {
    sites: 0,
    sitesList: [],
    telemetry: null,
    confusion: null,
    authority: null,
    schema: null,
    coverage: null,
    dashboardIndex: [],
    llmAiVisibilityIndex: null,
    executiveSummary: null,
    journey: null,
    searchDiagnostics: null,
    experience: null,
    aiReadability: null,
    llmMentions: null,
  };
}

function dashboardOverviewResponseFromCache(row, refresh) {
  const serialized = serializeCacheRow(row);
  const freshness = cacheMetadata(row);
  return {
    data: serialized?.payload || emptyDashboardOverview(),
    freshness: { overview: freshness },
    generatedAt: freshness.generatedAt,
    stale: !row || isCacheStale(row),
    refreshQueued: refresh?.queued || false,
    refreshQueueReason: refresh?.reason || null,
    jobId: refresh?.jobId || null,
  };
}

function moduleResponseFromCache(row, refresh, moduleKey) {
  const serialized = serializeCacheRow(row);
  const freshness = cacheMetadata(row);
  return {
    data: serialized?.payload || null,
    freshness: { [moduleKey]: freshness },
    generatedAt: freshness.generatedAt,
    stale: !row || isCacheStale(row),
    refreshQueued: refresh?.queued || false,
    refreshQueueReason: refresh?.reason || null,
    jobId: refresh?.jobId || null,
  };
}

function llmOverviewResponseFromCache(row, refresh) {
  const serialized = serializeCacheRow(row);
  const freshness = cacheMetadata(row);
  const payload = serialized?.payload || null;
  const sourceRows = payload?.summary?.platformBreakdown || [];
  const sources = {};
  for (const row of sourceRows) {
    if (!row?.source) continue;
    sources[row.source] = row;
  }
  return {
    data: {
      sources,
      combined: payload,
    },
    freshness: { llm_mentions_overview: freshness },
    generatedAt: freshness.generatedAt,
    stale: !row || isCacheStale(row),
    refreshQueued: refresh?.queued || false,
    refreshQueueReason: refresh?.reason || null,
    jobId: refresh?.jobId || null,
  };
}

async function enqueueIfStale(row, identity, request) {
  if (row && !isCacheStale(row)) return { queued: false, reason: 'fresh_cache', jobId: null };
  const user = getUserContext(request);
  return enqueueRefreshJob(identity, { requestedBy: user.userId, priority: row ? 0 : 5 });
}

export async function route(request) {
  const { method, url } = request;

  if ((method === 'GET' || method === 'HEAD') && url.pathname === '/') {
    return {
      status: 200,
      body: {
        ok: true,
        service: 'gpto-insights-api',
        message: 'GPTO Insights API Gateway is running. Use /internal/health for health checks.',
        health: '/internal/health',
      },
    };
  }

  if ((method === 'GET' || method === 'HEAD') && url.pathname === '/favicon.ico') {
    return { status: 204, body: null };
  }

  if ((method === 'GET' || method === 'HEAD') && url.pathname === '/internal/health') {
    return {
      status: 200,
      body: {
        ok: true,
        service: 'gpto-insights-api',
        time: new Date().toISOString(),
      },
    };
  }

  if (url.pathname.startsWith('/internal/') || url.pathname.startsWith('/v1/')) {
    requireAuthOrThrow(request);
  }

  if (method === 'GET' && url.pathname === '/v1/dashboard/overview') {
    return handleDashboardOverviewGet(request);
  }

  const moduleMatch = url.pathname.match(/^\/v1\/dashboard\/module\/([^/]+)$/);
  if (method === 'GET' && moduleMatch) {
    return handleDashboardModuleGet(request, moduleMatch[1]);
  }

  if (method === 'GET' && url.pathname === '/v1/llm-mentions/overview') {
    return handleLlmMentionsOverviewGet(request);
  }

  if (method === 'POST' && url.pathname === '/internal/refresh/dashboard') {
    return handleDashboardRefreshPost(request);
  }

  if (method === 'POST' && url.pathname === '/internal/refresh/llm-mentions') {
    return handleLlmMentionsRefreshPost(request);
  }

  if (method === 'POST' && url.pathname === '/internal/refresh/process') {
    return handleRefreshProcessPost(request);
  }

  return { status: 404, body: { error: 'Not found' } };
}

async function handleDashboardOverviewGet(request) {
  const search = request.url.searchParams;
  const siteId = search.get('siteId') || null;
  const portalScope = normalizePortal(search.get('portal'));
  const rangeKey = normalizeRange(search.get('range'));
  const user = getUserContext(request);

  await assertSiteAccess({ siteId, portalScope, user });

  const identity = buildCacheIdentity({
    portalScope,
    moduleKey: 'overview',
    siteId,
    rangeKey,
    params: { portalScope },
  });
  const row = await getCacheRow(identity);
  const refresh = await enqueueIfStale(row, identity, request);
  return { status: 200, body: dashboardOverviewResponseFromCache(row, refresh) };
}

async function handleDashboardModuleGet(request, moduleKey) {
  const search = request.url.searchParams;
  const siteId = search.get('siteId') || null;
  const portalScope = normalizePortal(search.get('portal'));
  const rangeKey = normalizeRange(search.get('range'));
  const user = getUserContext(request);
  if (!DASHBOARD_MODULES.includes(moduleKey)) {
    return { status: 404, body: { error: `Unsupported MVP module: ${moduleKey}` } };
  }

  await assertSiteAccess({ siteId, portalScope, user });

  const identity = buildCacheIdentity({
    portalScope,
    moduleKey,
    siteId,
    rangeKey,
    params: { portalScope },
  });
  const row = await getCacheRow(identity);
  const refresh = await enqueueIfStale(row, identity, request);
  return { status: 200, body: moduleResponseFromCache(row, refresh, moduleKey) };
}

async function handleLlmMentionsOverviewGet(request) {
  const search = request.url.searchParams;
  const siteId = search.get('siteId');
  if (!siteId) return { status: 400, body: { error: 'siteId is required' } };
  const portalScope = normalizePortal(search.get('portal'));
  const user = getUserContext(request);
  await assertSiteAccess({ siteId, portalScope, user });

  const days = Number(search.get('days') || 7);
  const sources = (search.get('sources') || 'chat_gpt,google_ai_overviews')
    .split(',')
    .map((source) => source.trim())
    .filter(Boolean);
  const rangeKey = `${Number.isFinite(days) ? days : 7}d`;
  const identity = buildCacheIdentity({
    portalScope,
    moduleKey: 'llm_mentions_overview',
    siteId,
    rangeKey,
    params: { days, sources },
  });
  const row = await getCacheRow(identity);
  const refresh = await enqueueIfStale(row, identity, request);
  return { status: 200, body: llmOverviewResponseFromCache(row, refresh) };
}

async function handleDashboardRefreshPost(request) {
  const body = await readJson(request);
  if (body.processQueued === true) {
    return handleRefreshProcessPost(request, body);
  }
  const siteId = body.siteId || null;
  const portalScope = normalizePortal(body.portalScope || body.portal);
  const rangeKey = normalizeRange(body.range);
  const modules = Array.isArray(body.modules) && body.modules.length > 0
    ? body.modules
    : ['telemetry', 'authority', 'executive_summary', 'experience', 'search_diagnostics'];
  const user = getUserContext(request);
  await assertSiteAccess({ siteId, portalScope, user });

  const results = [];
  for (const moduleKey of modules.filter((key) => DASHBOARD_MODULES.includes(key) && key !== 'overview')) {
    const identity = buildCacheIdentity({
      portalScope,
      moduleKey,
      siteId,
      rangeKey,
      params: { portalScope },
    });
    const payload = await buildModule(moduleKey, { siteId, rangeKey, portalScope });
    await upsertCacheRow(identity, payload, { ttlSeconds: ttlForModule(moduleKey) });
    results.push({ moduleKey, ok: true });
  }

  const overviewIdentity = buildCacheIdentity({
    portalScope,
    moduleKey: 'overview',
    siteId,
    rangeKey,
    params: { portalScope },
  });
  const overview = await buildDashboardOverview({ siteId, rangeKey, portalScope });
  await upsertCacheRow(overviewIdentity, overview, { ttlSeconds: ttlForModule('overview') });
  results.push({ moduleKey: 'overview', ok: true });

  return {
    status: 200,
    body: {
      ok: true,
      siteId,
      portalScope,
      range: rangeKey,
      results,
    },
  };
}

async function handleRefreshProcessPost(request, providedBody = null) {
  const body = providedBody || (await readJson(request));
  const limit = Math.max(1, Math.min(Number(body.limit || 3), 10));
  const jobs = await claimRefreshJobs(limit);
  const results = [];

  for (const job of jobs) {
    try {
      const identity = {
        portalScope: job.portal_scope,
        moduleKey: job.module_key,
        siteId: job.site_id,
        rangeKey: job.range_key,
        params: job.params || {},
        paramsHash: job.params_hash,
        modelVersion: job.model_version,
      };
      const payload =
        job.module_key === 'llm_mentions_overview'
          ? await buildLlmMentionsOverview({
              siteId: job.site_id,
              days: Number(job.params?.days || 7),
              sources: Array.isArray(job.params?.sources) ? job.params.sources : ['chat_gpt', 'google_ai_overviews'],
            })
          : await buildModule(job.module_key, {
              siteId: job.site_id,
              rangeKey: job.range_key,
              portalScope: job.portal_scope,
            });

      await upsertCacheRow(identity, payload, { ttlSeconds: ttlForModule(job.module_key) });
      await completeRefreshJob(job.id, { ok: true });
      results.push({ jobId: job.id, moduleKey: job.module_key, ok: true });
    } catch (error) {
      await completeRefreshJob(job.id, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      results.push({
        jobId: job.id,
        moduleKey: job.module_key,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    status: 200,
    body: {
      ok: true,
      claimed: jobs.length,
      results,
    },
  };
}

async function handleLlmMentionsRefreshPost(request) {
  const body = await readJson(request);
  const siteId = body.siteId;
  if (!siteId) return { status: 400, body: { error: 'siteId is required' } };
  const portalScope = normalizePortal(body.portalScope || body.portal);
  const user = getUserContext(request);
  await assertSiteAccess({ siteId, portalScope, user });

  const sources = Array.isArray(body.sources) && body.sources.length > 0
    ? body.sources
    : ['chat_gpt', 'google_ai_overviews'];
  const days = Number(body.days || 7);
  const payload = await buildLlmMentionsOverview({ siteId, days, sources });
  const identity = buildCacheIdentity({
    portalScope,
    moduleKey: 'llm_mentions_overview',
    siteId,
    rangeKey: `${Number.isFinite(days) ? days : 7}d`,
    params: { days, sources },
  });
  await upsertCacheRow(identity, payload, { ttlSeconds: ttlForModule('llm_mentions_overview') });

  return {
    status: 200,
    body: {
      ok: true,
      siteId,
      sources,
      note: 'This MVP refresh rebuilds the cache from existing LLM snapshot/rollup tables. DataForSEO live refresh should be wired only in this POST path.',
    },
  };
}
