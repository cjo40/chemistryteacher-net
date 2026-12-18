// Private stats dashboard: https://chemistryteacher.net/data/<DASHBOARD_KEY>/dashboard
// Opens only when (1) the request comes from an allowed state (DASHBOARD_ALLOWED_REGIONS, default US-AZ)
// and (2) the key in the link matches DASHBOARD_KEY (set in Cloudflare, never in GitHub).
// Anything else gets the site's normal "Page not found".
import { notFound, ensureSchema, siteIndex, allowedHere } from '../../lib/common.js';
import { maybeCollect, gql } from '../../lib/collect.js';
import { DASHBOARD_HTML } from '../../lib/dashboard_html.js';

function same(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export async function onRequestGet(ctx) {
  const { request, env, params } = ctx;
  const parts = Array.isArray(params.path) ? params.path : [params.path].filter(Boolean);
  if (!allowedHere(request.cf, env.DASHBOARD_ALLOWED_REGIONS)) return notFound(env, request);
  if (!env.DASHBOARD_KEY || env.DASHBOARD_KEY.length < 12 || !same(parts[0] || '', env.DASHBOARD_KEY)) return notFound(env, request);
  const priv = { 'x-robots-tag': 'noindex, nofollow, noarchive', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };

  if (parts.length === 2 && parts[1] === 'dashboard') {
    return new Response(DASHBOARD_HTML, { headers: { ...priv, 'content-type': 'text/html; charset=utf-8' } });
  }
  if (parts.length === 2 && parts[1] === 'api') {
    if (!env.DB) return Response.json({ error: 'Database not connected yet' }, { status: 503, headers: priv });
    let collect = null;
    try { collect = await maybeCollect(env, request.url); } catch (e) { collect = { error: String(e.message || e).slice(0, 300) }; }
    const data = await api(env, new URL(request.url), request.url);
    data.collect = collect;
    return Response.json(data, { headers: priv });
  }
  if (parts.length === 2 && parts[1] === 'probe') {
    // Which location fields does Cloudflare's request data offer on this plan? (names only, no visitor data)
    const out = {};
    try {
      const t = await gql(env, '{ __schema { types { name fields { name } } } }', {});
      const ty = t.__schema.types.find(x => /^ZoneHttpRequestsAdaptiveGroupsDimensions$/i.test(x.name)) ||
                 t.__schema.types.find(x => /HttpRequestsAdaptiveGroupsDimensions$/i.test(x.name));
      out.type = ty && ty.name;
      out.fields = ty ? ty.fields.map(f => f.name).filter(n => /region|city|subdiv|state|asn|colo|country|metro|postal/i.test(n)) : [];
    } catch (e) { out.schemaError = String(e.message || e).slice(0, 300); }
    out.tests = {};
    const now = new Date(), from = new Date(Date.now() - 3600e3);
    for (const f of (out.fields || []).filter(n => /region|subdiv|state/i.test(n))) {
      try {
        const d = await gql(env, `query($z: string!, $s: Time!, $e: Time!){ viewer { zones(filter:{zoneTag:$z}) { httpRequestsAdaptiveGroups(limit: 3, filter:{datetime_geq:$s, datetime_lt:$e}) { count dimensions { ${f} } } } } }`,
          { z: env.ZONE_ID, s: from.toISOString(), e: now.toISOString() });
        out.tests[f] = 'works';
      } catch (e) { out.tests[f] = String(e.message || e).slice(0, 160); }
    }
    return Response.json(out, { headers: priv });
  }
  return notFound(env, request);
}

export async function onRequest(ctx) { return notFound(ctx.env, ctx.request); }

async function api(env, u, url) {
  const db = env.DB;
  await ensureSchema(db);
  const now = Math.floor(Date.now() / 1000);
  let to = Math.min(+u.searchParams.get('to') || now, now + 900);
  let from = +u.searchParams.get('from') || (to - 86400);
  if (from >= to) from = to - 3600;
  const span = to - from;
  const g = span <= 2 * 86400 ? 900 : span <= 45 * 86400 ? 3600 : 86400;
  const pFrom = from - span, pTo = from;
  const W = 'b>=?1 AND b<?2';
  const q = (sql, ...extra) => db.prepare(sql).bind(from, to, ...extra);
  const res = await db.batch([
    q(`SELECT (b/?3)*?3 t, slug, SUM(n) n FROM c WHERE ${W} AND src='cf' AND kind='view' GROUP BY t, slug`, g),
    q(`SELECT (b/3600)*3600 t, slug, SUM(n) n FROM c WHERE ${W} AND src='cf' AND kind='view' AND res=900 GROUP BY t, slug`),
    q(`SELECT slug, cc, rg, SUM(n) n FROM c WHERE ${W} AND src='cf' AND kind='view' GROUP BY slug, cc, rg`),
    q(`SELECT slug, cc, rg, SUM(n) n FROM c WHERE ${W} AND src='bc' AND kind='visit' GROUP BY slug, cc, rg`),
    q(`SELECT slug, dev, SUM(n) n FROM c WHERE ${W} AND src='bc' AND kind='visit' GROUP BY slug, dev`),
    q(`SELECT slug, dev, SUM(n) n FROM c WHERE ${W} AND src='cf' AND kind='view' GROUP BY slug, dev`),
    q(`SELECT slug, d, SUM(n) n, SUM(secs) secs FROM c WHERE ${W} AND src='bc' AND kind='visit' GROUP BY slug, d`),
    q(`SELECT slug, d, SUM(n) n FROM c WHERE ${W} AND src='bc' AND kind='ms' GROUP BY slug, d`),
    q(`SELECT slug, d, SUM(n) n FROM c WHERE ${W} AND src='bc' AND kind='mode' GROUP BY slug, d`),
    q(`SELECT slug, d, SUM(n) n FROM c WHERE ${W} AND src='cf' AND kind='view' AND d!='' GROUP BY slug, d`),
    q(`SELECT slug, d, SUM(n) n FROM c WHERE ${W} AND src='cf' AND kind='dl' GROUP BY slug, d`),
    db.prepare(`SELECT slug, SUM(n) n FROM c WHERE b>=?1 AND b<?2 AND src='cf' AND kind='view' GROUP BY slug`).bind(pFrom, pTo),
    db.prepare(`SELECT k, v FROM meta WHERE k IN ('cf_until','collected_at')`),
    db.prepare(`SELECT MIN(b) first FROM c`),
    db.prepare(`SELECT MIN(b) first FROM c WHERE src='bc'`),
  ]);
  const r = i => res[i].results || [];
  const metaRows = Object.fromEntries(r(12).map(x => [x.k, +x.v]));
  return {
    from, to, g, now,
    index: await siteIndex(env, url),
    series: r(0), hours: r(1), geoViews: r(2), geoVisits: r(3), devVisits: r(4), devViews: r(5),
    visits: r(6), ms: r(7), modes: r(8), linkModes: r(9), downloads: r(10), prev: r(11),
    dataUntil: metaRows.cf_until || null, collectedAt: metaRows.collected_at || null,
    firstData: (r(13)[0] || {}).first || null,
    firstVisit: (r(14)[0] || {}).first || null,
  };
}
