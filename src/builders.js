import { db } from './db.js';
import { rangeToDays } from './types.js';

function iso(value) {
  return value ? new Date(value).toISOString() : null;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function average(values) {
  const clean = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  if (clean.length === 0) return 0;
  return Math.round(clean.reduce((sum, value) => sum + value, 0) / clean.length);
}

function confidenceLevel(count) {
  if (count > 20) return 'High';
  if (count > 5) return 'Medium';
  if (count > 0) return 'Low';
  return 'Unknown';
}

function dateWindow(rangeKey) {
  const end = new Date();
  const start = new Date(end);
  start.setDate(end.getDate() - rangeToDays(rangeKey));
  return { start, end };
}

async function getScopedSiteIds(siteId) {
  const sql = db();
  if (siteId) return [siteId];
  const rows = await sql`SELECT id FROM sites ORDER BY created_at DESC`;
  return rows.map((row) => row.id);
}

async function getSitesList(siteId) {
  const sql = db();
  if (siteId) {
    return sql`
      SELECT id, domain, status, created_at, updated_at
      FROM sites
      WHERE id = ${siteId}::uuid
      ORDER BY domain ASC
    `;
  }
  return sql`
    SELECT id, domain, status, created_at, updated_at
    FROM sites
    ORDER BY domain ASC
  `;
}

function mergeCountedJson(rows, field, keyName, limit = 5) {
  const map = new Map();
  for (const row of rows) {
    for (const item of asArray(row[field])) {
      const key = item?.[keyName];
      if (!key) continue;
      const current = map.get(key) || { ...item, count: 0 };
      current.count += Number(item.count || item.views || item.pageViews || 0);
      map.set(key, current);
    }
  }
  return Array.from(map.values()).sort((a, b) => (b.count || 0) - (a.count || 0)).slice(0, limit);
}

export async function buildTelemetry({ siteId, rangeKey }) {
  const sql = db();
  const siteIds = await getScopedSiteIds(siteId);
  const { start, end } = dateWindow(rangeKey);
  if (siteIds.length === 0) {
    return emptyTelemetry(rangeKey, start, end);
  }
  const rows = await sql`
    SELECT day, visits, page_views, searches, interactions, top_pages, top_intents, created_at
    FROM dashboard_rollups_daily
    WHERE site_id = ANY(${siteIds}::uuid[])
      AND day >= ${start}
      AND day <= ${end}
    ORDER BY day ASC
  `;
  if (rows.length === 0) {
    return emptyTelemetry(rangeKey, start, end);
  }

  const series = rows.map((row) => ({
    date: iso(row.day)?.slice(0, 10),
    visits: row.visits || 0,
    pageViews: row.page_views || 0,
    searches: row.searches || 0,
    interactions: row.interactions || 0,
  }));
  const totals = rows.reduce(
    (sum, row) => ({
      visits: sum.visits + (row.visits || 0),
      pageViews: sum.pageViews + (row.page_views || 0),
      searches: sum.searches + (row.searches || 0),
      interactions: sum.interactions + (row.interactions || 0),
    }),
    { visits: 0, pageViews: 0, searches: 0, interactions: 0 }
  );
  const first = series[0] || {};
  const last = series[series.length - 1] || {};
  const trend = {
    visits: computeTrend(last.visits || 0, first.visits || 0),
    pageViews: computeTrend(last.pageViews || 0, first.pageViews || 0),
    searches: computeTrend(last.searches || 0, first.searches || 0),
    interactions: computeTrend(last.interactions || 0, first.interactions || 0),
  };

  return {
    range: { start: start.toISOString(), end: end.toISOString(), range: rangeKey },
    totals,
    trend,
    series,
    topPages: mergeCountedJson(rows, 'top_pages', 'url'),
    topIntents: mergeCountedJson(rows, 'top_intents', 'intent'),
    llmMentionsSignals: null,
  };
}

function emptyTelemetry(rangeKey, start, end) {
  return {
    range: { start: start.toISOString(), end: end.toISOString(), range: rangeKey },
    totals: { visits: 0, pageViews: 0, searches: 0, interactions: 0 },
    trend: { visits: 0, pageViews: 0, searches: 0, interactions: 0 },
    series: [],
    topPages: [],
    topIntents: [],
    llmMentionsSignals: null,
    insufficientData: { message: 'No cached telemetry rollups are available for this range yet.' },
  };
}

function computeTrend(current, previous) {
  if (!previous) return current > 0 ? 1 : 0;
  return (current - previous) / previous;
}

export async function buildAuthority({ siteId, rangeKey }) {
  const sql = db();
  const siteIds = await getScopedSiteIds(siteId);
  const { start, end } = dateWindow(rangeKey);
  if (siteIds.length === 0) return emptyAuthority();
  const rows = await sql`
    SELECT authority_score, trust_signals, blockers, confidence, created_at
    FROM authority_signals
    WHERE site_id = ANY(${siteIds}::uuid[])
      AND window_start >= ${start}
      AND window_end <= ${end}
    ORDER BY created_at DESC
    LIMIT 25
  `;
  if (rows.length === 0) return emptyAuthority();
  const authorityScore = average(rows.map((row) => row.authority_score || 0));
  return {
    authorityScore,
    trustSignals: rows.flatMap((row) => asArray(row.trust_signals)).slice(0, 8),
    confidenceGaps: authorityScore < 60 ? ['Authority signals are below target range.'] : [],
    blockers: Array.from(new Set(rows.flatMap((row) => asArray(row.blockers)))).slice(0, 8),
    confidence: { level: confidenceLevel(rows.length), score: average(rows.map((row) => row.confidence || 0)) },
  };
}

function emptyAuthority() {
  return {
    authorityScore: 0,
    trustSignals: [],
    confidenceGaps: [],
    blockers: [],
    confidence: { level: 'Unknown', score: 0 },
  };
}

export async function buildExperience({ siteId, rangeKey }) {
  const sql = db();
  const siteIds = await getScopedSiteIds(siteId);
  const { start, end } = dateWindow(rangeKey);
  if (siteIds.length === 0) return { pages: [], insufficientData: { message: 'No sites available.' } };
  const rows = await sql`
    SELECT url, engagement, technical, page_quality, score, confidence, created_at
    FROM experience_signals
    WHERE site_id = ANY(${siteIds}::uuid[])
      AND window_start >= ${start}
      AND window_end <= ${end}
    ORDER BY created_at DESC
    LIMIT 25
  `;
  return {
    pages: rows.map((row) => ({
      url: row.url,
      engagement: row.engagement,
      technical: row.technical,
      pageQuality: row.page_quality,
      score: row.score,
      confidence: row.confidence,
    })),
    insufficientData: rows.length === 0 ? { message: 'No cached experience diagnostics are available yet.' } : null,
  };
}

export async function buildSearchDiagnostics({ siteId, rangeKey }) {
  const sql = db();
  const siteIds = await getScopedSiteIds(siteId);
  const { start, end } = dateWindow(rangeKey);
  if (siteIds.length === 0) return { rows: [], insufficientData: { message: 'No sites available.' } };
  const rows = await sql`
    SELECT query_hash, query_class, reformulations, zero_result_hints, affected_pages, confidence, created_at
    FROM search_signals
    WHERE site_id = ANY(${siteIds}::uuid[])
      AND window_start >= ${start}
      AND window_end <= ${end}
    ORDER BY created_at DESC
    LIMIT 50
  `;
  return {
    rows: rows.map((row) => ({
      queryHash: row.query_hash,
      queryClass: row.query_class,
      reformulations: row.reformulations,
      zeroResultHints: row.zero_result_hints,
      affectedPages: row.affected_pages,
      confidence: row.confidence,
    })),
    insufficientData: rows.length === 0 ? { message: 'No cached search diagnostics are available yet.' } : null,
  };
}

export async function buildExecutiveSummary(input) {
  const [telemetry, authority, experience, searchDiagnostics] = await Promise.all([
    buildTelemetry(input),
    buildAuthority(input),
    buildExperience(input),
    buildSearchDiagnostics(input),
  ]);

  const insights = [
    {
      question: 'Is the site gaining usable AI-search momentum?',
      answer:
        telemetry.totals.pageViews > 0
          ? `${telemetry.totals.pageViews.toLocaleString()} page views and ${telemetry.totals.searches.toLocaleString()} searches are represented in cached rollups for this range.`
          : 'No cached telemetry rollups are available for this range yet.',
    },
    {
      question: 'Are trust signals strong enough?',
      answer:
        authority.authorityScore > 0
          ? `Authority is currently ${authority.authorityScore}/100 with ${authority.trustSignals.length} trust signals represented.`
          : 'Authority signals are still building.',
    },
    {
      question: 'What needs attention first?',
      answer:
        searchDiagnostics.rows.length > 0
          ? 'Search diagnostics show user-query friction that should be reviewed before deeper content changes.'
          : experience.pages.length > 0
            ? 'Experience diagnostics are available; prioritize low-scoring pages first.'
            : 'No cached search or experience diagnostics are available yet.',
    },
  ];

  return { insights, aiVisibility: null };
}

export async function buildLlmMentionsOverview({ siteId, days = 7, sources = ['chat_gpt', 'google_ai_overviews'] }) {
  const sql = db();
  if (!siteId) {
    const error = new Error('siteId is required for LLM Mentions overview');
    error.statusCode = 400;
    throw error;
  }
  const since = new Date();
  since.setDate(since.getDate() - Number(days || 7));

  const [rollups, observations, snapshots] = await Promise.all([
    sql`
      SELECT day, rollup_type, source, payload, updated_at
      FROM llm_mentions_rollups_daily
      WHERE site_id = ${siteId}::uuid
        AND source = ANY(${sources}::text[])
        AND day >= ${since}
      ORDER BY day ASC
    `,
    sql`
      SELECT id, question, answer_preview, cited_domains, retrieved_domains, brand_entities,
             fan_out_queries, site_mentioned, site_cited, outcome, mentions,
             ai_search_volume, impressions, source, fetched_at
      FROM llm_mentions_prompt_observations
      WHERE site_id = ${siteId}::uuid
        AND source = ANY(${sources}::text[])
        AND fetched_at >= ${since}
      ORDER BY fetched_at DESC
      LIMIT 100
    `,
    sql`
      SELECT endpoint, target_key, response_data, status, source, source_context, fetched_at, expires_at
      FROM llm_mentions_snapshots
      WHERE site_id = ${siteId}::uuid
        AND status = 'success'
      ORDER BY fetched_at DESC
      LIMIT 50
    `,
  ]);

  const metrics = observations.reduce(
    (sum, row) => ({
      mentions: sum.mentions + (row.mentions || 0),
      aiSearchVolume: sum.aiSearchVolume + (row.ai_search_volume || 0),
      impressions: sum.impressions + (row.impressions || 0),
    }),
    { mentions: 0, aiSearchVolume: 0, impressions: 0 }
  );
  const counts = observations.reduce(
    (sum, row) => {
      sum[row.outcome] = (sum[row.outcome] || 0) + 1;
      return sum;
    },
    { cited: 0, retrieved_not_cited: 0, not_seen: 0 }
  );

  return {
    siteId,
    days: Number(days || 7),
    sources,
    summary: {
      metrics,
      topPages: collectRollupList(rollups, 'topPages'),
      topDomains: collectRollupList(rollups, 'topDomains'),
      searchExamples: observations.slice(0, 6).map((row) => ({
        question: row.question,
        answerPreview: row.answer_preview,
        source: row.source,
        outcome: row.outcome,
      })),
      platformBreakdown: sources.map((source) => {
        const rows = observations.filter((row) => row.source === source);
        return {
          source,
          mentions: rows.reduce((sum, row) => sum + (row.mentions || 0), 0),
          aiSearchVolume: rows.reduce((sum, row) => sum + (row.ai_search_volume || 0), 0),
          impressions: rows.reduce((sum, row) => sum + (row.impressions || 0), 0),
        };
      }),
      trend: rollups
        .filter((row) => row.rollup_type === 'summary')
        .map((row) => ({ day: iso(row.day)?.slice(0, 10), source: row.source, metrics: row.payload })),
      lastUpdatedAt: iso(observations[0]?.fetched_at || snapshots[0]?.fetched_at),
    },
    promptIntelligence: {
      summary: { counts, totalActivePrompts: observations.length },
      prompts: observations.map((row) => ({
        id: row.id,
        question: row.question,
        answerPreview: row.answer_preview,
        citedDomains: row.cited_domains || [],
        retrievedDomains: row.retrieved_domains || [],
        brandEntities: row.brand_entities || [],
        fanOutQueries: row.fan_out_queries || [],
        siteMentioned: row.site_mentioned,
        siteCited: row.site_cited,
        outcome: row.outcome,
        source: row.source,
        fetchedAt: iso(row.fetched_at),
      })),
    },
    sourceGap: {
      summary: {
        counts: {
          protect: counts.cited || 0,
          optimize: counts.retrieved_not_cited || 0,
          create: counts.not_seen || 0,
        },
      },
      opportunities: [],
      pageActions: [],
    },
    competitors: {
      summary: { comparison: collectRollupList(rollups, 'comparison'), lastUpdatedAt: iso(snapshots[0]?.fetched_at) },
    },
    snapshots: snapshots.map((row) => ({
      endpoint: row.endpoint,
      targetKey: row.target_key,
      source: row.source,
      sourceContext: row.source_context,
      fetchedAt: iso(row.fetched_at),
      expiresAt: iso(row.expires_at),
    })),
  };
}

function collectRollupList(rows, property) {
  const out = [];
  for (const row of rows) {
    const value = row.payload?.[property];
    if (Array.isArray(value)) out.push(...value);
  }
  return out.slice(0, 10);
}

export async function buildDashboardOverview(input) {
  const sites = await getSitesList(input.siteId);
  const [telemetry, authority, executiveSummary, experience, searchDiagnostics] = await Promise.all([
    buildTelemetry(input),
    buildAuthority(input),
    buildExecutiveSummary(input),
    buildExperience(input),
    buildSearchDiagnostics(input),
  ]);

  let llmMentions = null;
  if (input.siteId) {
    llmMentions = await buildLlmMentionsOverview({
      siteId: input.siteId,
      days: rangeToDays(input.rangeKey),
      sources: ['chat_gpt', 'google_ai_overviews'],
    }).catch(() => null);
  }

  return {
    sites: sites.length,
    sitesList: sites.map((site) => ({
      id: site.id,
      domain: site.domain,
      status: site.status,
      createdAt: iso(site.created_at),
      updatedAt: iso(site.updated_at),
    })),
    telemetry,
    authority,
    executiveSummary,
    experience,
    searchDiagnostics,
    llmMentions,
    confusion: null,
    schema: null,
    coverage: null,
    dashboardIndex: [],
    llmAiVisibilityIndex: null,
    journey: null,
    aiReadability: null,
  };
}

export async function buildModule(moduleKey, input) {
  if (moduleKey === 'overview') return buildDashboardOverview(input);
  if (moduleKey === 'telemetry') return buildTelemetry(input);
  if (moduleKey === 'authority') return buildAuthority(input);
  if (moduleKey === 'executive_summary') return buildExecutiveSummary(input);
  if (moduleKey === 'experience') return buildExperience(input);
  if (moduleKey === 'search_diagnostics') return buildSearchDiagnostics(input);
  if (moduleKey === 'llm_mentions_overview') {
    return buildLlmMentionsOverview({
      siteId: input.siteId,
      days: rangeToDays(input.rangeKey),
      sources: ['chat_gpt', 'google_ai_overviews'],
    });
  }
  const error = new Error(`Unsupported MVP module: ${moduleKey}`);
  error.statusCode = 404;
  throw error;
}
