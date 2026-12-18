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
  if (parts.length === 2 && (parts[1] === 'api' || parts[1] === 'rows')) {
    if (!env.DB) return Response.json({ error: 'Database not connected yet' }, { status: 503, headers: priv });
    try {
      let collect = null;
      try { collect = await maybeCollect(env, request.url); } catch (e) { collect = { error: String(e.message || e).slice(0, 300) }; }
      const body = parts[1] === 'rows'
        ? await rows(env, new URL(request.url), request.url, collect)
        : await api(env, new URL(request.url), request.url, collect);
      return new Response(body, { headers: { ...priv, 'content-type': 'application/json; charset=utf-8' } });
    } catch (e) {
      const msg = String(e.message || e);
      const limit = /limit|exceeded|quota/i.test(msg);
      return Response.json({ error: limit
        ? 'Cloudflare\'s free daily database allowance is used up. Counting resumes and this page works again after 5 PM Arizona time (midnight UTC).'
        : 'The stats server had a problem: ' + msg.slice(0, 200) }, { status: 503, headers: priv });
    }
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

// Answers are remembered for 10 minutes (one small read instead of thousands).
async function api(env, u, url, collect) {
  const db = env.DB;
  await ensureSchema(db);
  const now = Math.floor(Date.now() / 1000);
  const R = 900;  // ranges snap to 15 minutes so repeat visits share the remembered answer
  let to = Math.floor(Math.min(+u.searchParams.get('to') || now, now + 900) / R) * R + R;
  let from = Math.floor((+u.searchParams.get('from') || (to - 86400)) / R) * R;
  if (from >= to) from = to - 3600;
  const key = 'api3:' + from + ':' + to;
  const hit = await db.prepare('SELECT t, v FROM cache WHERE k=?').bind(key).first();
  if (hit && hit.t > now - 600 && !(collect && collect.ok)) return hit.v;

  const span = to - from;
  const g = span <= 2 * 86400 ? 900 : span <= 45 * 86400 ? 3600 : 86400;
  const fromH = Math.floor(from / 3600) * 3600;   // hourly kinds
  const pFrom = from - span, pTo = from;
  const q = (sql, a, b, ...extra) => db.prepare(sql).bind(a, b, ...extra);
  const K = (k, hourly) => `kind='${k}' AND b>=?1 AND b<?2`;
  const res = await db.batch([
    q(`SELECT (b/?3)*?3 t, slug, SUM(n) n FROM c2 WHERE ${K('v')} GROUP BY t, slug`, from, to, g),
    q(`SELECT (b/3600)*3600 t, slug, SUM(n) n FROM c2 WHERE ${K('v')} GROUP BY t, slug`, from, to),
    q(`SELECT slug, cc, rg, SUM(n) n FROM c2 WHERE ${K('vg')} GROUP BY slug, cc, rg`, fromH, to),
    q(`SELECT slug, cc, rg, SUM(n) n FROM c2 WHERE ${K('bv')} GROUP BY slug, cc, rg`, fromH, to),
    q(`SELECT slug, dev, SUM(n) n FROM c2 WHERE ${K('bv')} GROUP BY slug, dev`, fromH, to),
    q(`SELECT slug, dev, SUM(n) n FROM c2 WHERE ${K('vd')} GROUP BY slug, dev`, fromH, to),
    q(`SELECT slug, d, SUM(n) n, SUM(secs) secs FROM c2 WHERE ${K('bv')} GROUP BY slug, d`, fromH, to),
    q(`SELECT slug, d, SUM(n) n FROM c2 WHERE ${K('bm')} GROUP BY slug, d`, fromH, to),
    q(`SELECT slug, d, SUM(n) n FROM c2 WHERE ${K('bo')} GROUP BY slug, d`, fromH, to),
    q(`SELECT slug, d, SUM(n) n FROM c2 WHERE ${K('vq')} GROUP BY slug, d`, fromH, to),
    q(`SELECT slug, d, SUM(n) n FROM c2 WHERE ${K('dl')} GROUP BY slug, d`, fromH, to),
    q(`SELECT slug, SUM(n) n FROM c2 WHERE ${K('v')} GROUP BY slug`, pFrom, pTo),
    db.prepare(`SELECT k, v FROM meta WHERE k IN ('cf_until','collected_at')`),
    db.prepare(`SELECT MIN(b) first FROM c2 WHERE kind='v'`),
    db.prepare(`SELECT MIN(b) first FROM c2 WHERE kind='bv'`),
  ]);
  const r = i => res[i].results || [];
  const metaRows = Object.fromEntries(r(12).map(x => [x.k, +x.v]));
  const body = JSON.stringify({
    from, to, g, now,
    index: await siteIndex(env, url),
    series: r(0), hours: r(1), geoViews: r(2), geoVisits: r(3), devVisits: r(4), devViews: r(5),
    visits: r(6), ms: r(7), modes: r(8), linkModes: r(9), downloads: r(10), prev: r(11),
    dataUntil: metaRows.cf_until || null, collectedAt: metaRows.collected_at || null,
    firstData: (r(13)[0] || {}).first || null, firstVisit: (r(14)[0] || {}).first || null,
    collect,
    reads: res.reduce((s, x) => s + ((x.meta && x.meta.rows_read) || 0), 0),  // database rows this answer read
  });
  if (body.length < 1500000) {
    await db.prepare('INSERT INTO cache(k,t,v) VALUES(?1,?2,?3) ON CONFLICT(k) DO UPDATE SET t=?2, v=?3').bind(key, now, body).run();
  }
  return body;
}

// Raw hourly / 15-minute summary rows for one time span. The dashboard keeps finished days in the
// viewer's own browser, so it normally asks only for today (a few hundred rows instead of the whole range).
// Row: [kind, b, slug, d, cc, rg, dev, n, secs]. At most 32 days per request.
async function rows(env, u, url, collect) {
  const db = env.DB;
  await ensureSchema(db);
  const now = Math.floor(Date.now() / 1000);
  let to = Math.min(+u.searchParams.get('to') || now + 3600, now + 3600);
  let from = Math.max(+u.searchParams.get('from') || to, to - 32 * 86400, 0);
  from = Math.floor(from / 3600) * 3600; to = Math.ceil(to / 3600) * 3600;
  const res = await db.batch([
    db.prepare(`SELECT kind, b, slug, d, cc, rg, dev, n, secs FROM c2
                WHERE kind IN ('v','vg','vd','vq','dl','bv','bm','bo') AND b>=?1 AND b<?2`).bind(from, to),
    db.prepare(`SELECT k, v FROM meta WHERE k IN ('cf_until','collected_at','cf_format')`),
    db.prepare(`SELECT MIN(b) first FROM c2 WHERE kind='v'`),
    db.prepare(`SELECT MIN(b) first FROM c2 WHERE kind='bv'`),
  ]);
  const r = i => res[i].results || [];
  const m = Object.fromEntries(r(1).map(x => [x.k, x.v]));
  return JSON.stringify({
    from, to, now, ver: m.cf_format || '0',
    index: await siteIndex(env, url),
    dataUntil: +m.cf_until || null, collectedAt: +m.collected_at || null,
    firstData: (r(2)[0] || {}).first || null, firstVisit: (r(3)[0] || {}).first || null,
    collect,
    rows: r(0).map(x => [x.kind, x.b, x.slug, x.d, x.cc, x.rg, x.dev, x.n, x.secs]),
    reads: res.reduce((s, x) => s + ((x.meta && x.meta.rows_read) || 0), 0),
  });
}
