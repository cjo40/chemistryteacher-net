// Every 15 minutes at most: ask Cloudflare for the page-view and worksheet-download totals it already
// keeps for chemistryteacher.net, and save them as counts. Only grouped totals are requested:
// never IP addresses or user-agent strings. Cloudflare keeps about 30 days of these totals, so any
// time missed (no visitors, no dashboard opened) is filled in on the next run.
import { B15, HOUR, ensureSchema, upsert, siteIndex } from './common.js';

const DAY = 86400;
const QUERY_KEYS = ['topic', 'mode', 'combined', 'calorimetry', 'lab', 'level', 'unlock'];
const DEV = { desktop: 'computer', mobile: 'phone', tablet: 'tablet' };

async function meta(db, k) { const r = await db.prepare('SELECT v FROM meta WHERE k=?').bind(k).first(); return r ? r.v : null; }
function setMeta(db, k, v) { return db.prepare('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').bind(k, String(v)); }

export async function maybeCollect(env, url, force) {
  if (!env.DB || !env.CF_API_TOKEN || !env.ZONE_ID) return { skipped: 'not set up' };
  await ensureSchema(env.DB);
  const now = Math.floor(Date.now() / 1000);
  const FORMAT = '3';   // bump to re-collect the last 30 days after changing what is collected
  let until = +(await meta(env.DB, 'cf_until')) || 0;
  if ((await meta(env.DB, 'cf_format')) !== FORMAT) {
    await migrateOld(env.DB);
    await env.DB.batch([setMeta(env.DB, 'cf_format', FORMAT), setMeta(env.DB, 'cf_until', 0)]);
    until = 0; force = true;
  }
  if (!force && now - until < 15 * 60 + 300) return { skipped: 'fresh' };
  // Simple lock so two visits at the same moment don't both collect.
  const lock = await env.DB.prepare("INSERT INTO meta(k,v) VALUES('lock',?1) ON CONFLICT(k) DO UPDATE SET v=?1 WHERE CAST(v AS INTEGER) < ?2")
    .bind(String(now), now - 120).run();
  if (!lock.meta || !lock.meta.changes) return { skipped: 'busy' };
  try {
    const idx = await siteIndex(env, url);
    const end = Math.floor((now - 300) / B15) * B15;                     // whole 15-minute blocks, 5+ minutes old
    const oldest = Math.ceil((now - 30 * DAY + 2 * HOUR) / HOUR) * HOUR;  // Cloudflare keeps ~31 days
    // Start at a whole hour and re-check the last hour (late data); hourly rows are rebuilt whole.
    let start = Math.max(until ? Math.floor((until - HOUR) / HOUR) * HOUR : oldest, oldest);
    let chunks = 0;
    while (start < end && chunks < 4) {                                   // at most 4 days per run (first run backfills)
      const stop = Math.min(end, start + DAY);
      await collectRange(env, idx, start, stop);
      await setMeta(env.DB, 'cf_until', stop).run();
      start = stop; chunks++;
    }
    await env.DB.batch([setMeta(env.DB, 'collected_at', now),
                        env.DB.prepare('DELETE FROM cache WHERE t < ?').bind(now - 3600)]);
    return { ok: true, until: start };
  } finally {
    await env.DB.prepare("UPDATE meta SET v='0' WHERE k='lock'").run();
  }
}

// One time: move the end-of-visit counts from the first table layout (c) into c2, then drop c.
async function migrateOld(db) {
  const has = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='c'").first();
  if (!has) return;
  await db.batch([
    db.prepare(`INSERT INTO c2(kind,b,slug,d,cc,rg,dev,n,secs)
      SELECT CASE kind WHEN 'visit' THEN 'bv' WHEN 'ms' THEN 'bm' ELSE 'bo' END, (b/3600)*3600, slug, d,
             CASE kind WHEN 'visit' THEN cc ELSE '' END, CASE kind WHEN 'visit' THEN rg ELSE '' END, CASE kind WHEN 'visit' THEN dev ELSE '' END,
             SUM(n), SUM(secs)
      FROM c WHERE src='bc' GROUP BY 1,2,3,4,5,6,7
      ON CONFLICT(kind,b,slug,d,cc,rg,dev) DO UPDATE SET n=n+excluded.n, secs=secs+excluded.secs`),
    db.prepare('DROP TABLE c'),
  ]);
}

// Fields the Free plan may not offer are dropped automatically (remembered in meta 'gql_off').
const OPTIONAL = {
  query: 'clientrequestquery', device: 'clientdevicetype', bots: 'useragent',
  ctype: 'edgeresponsecontenttypename', source: 'requestsource', region: 'region', colo: 'colocode',
};
function query(env, off) {
  const has = k => !off.has(k);
  const region = env.CF_REGION_FIELD && has('region') ? ' ' + env.CF_REGION_FIELD : '';
  const bots = has('bots') ? ', AND: [' + ['bot', 'crawl', 'spider', 'slurp', 'headless', 'lighthouse', 'preview', 'monitor', 'python', 'curl']
      .map(w => `{userAgent_notlike: "%${w}%"}`).join(', ') + ']' : '';
  const src = has('source') ? ', requestSource: "eyeball"' : '';
  const ctype = has('ctype') ? ', edgeResponseContentTypeName: "html"' : '';
  const dev = has('device') ? ' clientDeviceType' : '';
  const qry = has('query') ? ' clientRequestQuery' : '';
  const colo = has('colo') ? ' coloCode' : '';   // nearest Cloudflare data center = rough region
  return `query($zone: string!, $s: Time!, $e: Time!) { viewer { zones(filter: {zoneTag: $zone}) {
  pages: httpRequestsAdaptiveGroups(limit: 10000, filter: {datetime_geq: $s, datetime_lt: $e${src},
      clientRequestHTTPMethodName: "GET", edgeResponseStatus: 200${ctype}${bots}}) {
    count dimensions { datetimeFifteenMinutes clientRequestPath${qry} clientCountryName${dev}${region}${colo} } }
  dls: httpRequestsAdaptiveGroups(limit: 10000, filter: {datetime_geq: $s, datetime_lt: $e${src},
      clientRequestHTTPMethodName: "GET", edgeResponseStatus_in: [200, 206], clientRequestPath_like: "/assets/worksheets/%"${bots}}) {
    count dimensions { datetimeFifteenMinutes clientRequestPath clientCountryName${dev}${region}${colo} } }
} } }`;
}

// Runs the query; if Cloudflare says a field isn't available on this plan, drops it and tries again.
async function fetchCounts(env, vars) {
  const off = new Set(String((await meta(env.DB, 'gql_off')) || '').split(',').filter(Boolean));
  for (let tries = 0; tries < 6; tries++) {
    try {
      return await gql(env, query(env, off), vars);
    } catch (e) {
      const msg = String(e.message || e).toLowerCase();
      const key = Object.keys(OPTIONAL).find(k => !off.has(k) && msg.includes(OPTIONAL[k]) && (k !== 'region' || (env.CF_REGION_FIELD && msg.includes(env.CF_REGION_FIELD.toLowerCase()))));
      if (!key) throw e;
      off.add(key);
      await setMeta(env.DB, 'gql_off', [...off].join(',')).run();
    }
  }
  throw new Error('GraphQL: too many unavailable fields');
}

export async function gql(env, q, vars) {
  const r = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.CF_API_TOKEN },
    body: JSON.stringify({ query: q, variables: vars }),
  });
  const j = await r.json();
  if (j.errors && j.errors.length) throw new Error('GraphQL: ' + j.errors.map(e => e.message).join('; '));
  return j.data;
}

async function collectRange(env, idx, s, e) {
  const data = await fetchCounts(env, { zone: env.ZONE_ID, s: new Date(s * 1000).toISOString(), e: new Date(e * 1000).toISOString() });
  const z = data.viewer.zones[0] || {};
  const slugs = new Set(idx.activities.map(a => a.slug));
  const wsOwner = {};
  idx.activities.forEach(a => (a.worksheets || []).forEach(f => { wsOwner[f] = a.slug; }));
  const agg = new Map();
  const add = (kind, b, slug, d, cc, rg, dev, n) => {
    const key = [kind, b, slug, d, cc, rg, dev].join('|');
    agg.set(key, (agg.get(key) || 0) + n);
  };
  const regionOf = dim => {
    const v = env.CF_REGION_FIELD ? dim[env.CF_REGION_FIELD] : '';
    if (dim.clientCountryName === 'US' && /^[A-Z]{2}$/.test(v || '')) return v;
    return /^[A-Z]{3}$/.test(dim.coloCode || '') ? '@' + dim.coloCode : '';   // '@PHX' = served by the Phoenix data center
  };
  for (const g of z.pages || []) {
    const dim = g.dimensions;
    let path = (dim.clientRequestPath || '').replace(/\.html$/, '').replace(/^\/+|\/+$/g, '');
    const slug = path === '' || path === 'index' ? 'home' : path;
    if (slug !== 'home' && !slugs.has(slug)) continue;
    const b = Math.floor(Date.parse(dim.datetimeFifteenMinutes) / 1000), h = Math.floor(b / HOUR) * HOUR;
    add('v', b, slug, '', '', '', '', g.count);
    add('vg', h, slug, '', cc(dim), regionOf(dim), '', g.count);
    if (dim.clientDeviceType) add('vd', h, slug, '', '', '', DEV[dim.clientDeviceType] || 'other', g.count);
    if (dim.clientRequestQuery) {
      try {
        const qs = new URLSearchParams(dim.clientRequestQuery);
        const d = QUERY_KEYS.filter(k => qs.get(k)).map(k => k + '=' + qs.get(k).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16)).join('&').slice(0, 40);
        if (d) add('vq', h, slug, d, '', '', '', g.count);
      } catch (err) {}
    }
  }
  for (const g of z.dls || []) {
    const dim = g.dimensions;
    const file = decodeURIComponent((dim.clientRequestPath || '').split('/').pop() || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40);
    if (!file) continue;
    const h = Math.floor(Date.parse(dim.datetimeFifteenMinutes) / 1000 / HOUR) * HOUR;
    add('dl', h, wsOwner[file] || 'other', file, '', '', '', g.count);
  }
  const rows = [...agg].map(([k, n]) => { const p = k.split('|'); return [p[0], +p[1], p[2], p[3], p[4], p[5], p[6], n, 0]; });
  // s is always a whole hour, so hourly rows in [s, e) are rebuilt completely from this query.
  const stmts = [env.DB.prepare("DELETE FROM c2 WHERE kind IN ('v','vg','vd','vq','dl') AND b>=?1 AND b<?2").bind(s, e)];
  for (let i = 0; i < rows.length; i += 2000) stmts.push(upsert(env.DB, rows.slice(i, i + 2000), 'set'));
  await env.DB.batch(stmts);
}
function cc(dim) { return /^[A-Z]{2}$/.test(dim.clientCountryName || '') ? dim.clientCountryName : 'XX'; }
