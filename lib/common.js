// Shared helpers for the visit counter (Pages Functions). Nothing here stores IPs or user agents.

export const B15 = 900; // 15-minute bucket, in seconds

export const BOT = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|monitor|uptime|curl|wget|python|httpclient|facebookexternalhit|bingpreview/i;

// One word for the kind of device. The user-agent string itself is never stored.
export function device(ua) {
  ua = ua || '';
  if (/CrOS/.test(ua)) return 'chromebook';
  if (/iPad|Tablet|Silk|Kindle/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua)) || (/Macintosh/.test(ua) && /Mobile\//.test(ua))) return 'tablet';
  if (/Mobi|iPhone|iPod|Android/.test(ua)) return 'phone';
  return 'computer';
}

// Country (2 letters) and, inside the US only, the state (2 letters). Nothing finer.
export function place(cf) {
  cf = cf || {};
  const cc = /^[A-Z]{2}$/.test(cf.country || '') ? cf.country : 'XX';
  const rg = cc === 'US' && /^[A-Z]{2}$/.test(cf.regionCode || '') ? cf.regionCode : '';
  return { cc, rg };
}

export const DETAIL = /^[A-Za-z0-9_.:=\- ]{1,40}$/;

// Counts live in small summary rows, one "kind" each, so the stats page only reads what it needs:
//   v  = page views per 15 min per activity        vg = page views per hour by country + region/data center
//   vd = page views per hour by device type        vq = page views per hour by ?topic= link   dl = worksheet downloads per hour
//   bv = end-of-visit messages per hour (time bin, place, device, seconds)   bm = sections finished   bo = mode switches
// One INSERT for many rows: rows = [[kind,b,slug,d,cc,rg,dev,n,secs], ...]
// mode 'add' adds to existing counts, 'set' replaces them (used when re-collecting the same time).
export function upsert(db, rows, mode) {
  const set = mode === 'set' ? 'n=excluded.n, secs=excluded.secs' : 'n=n+excluded.n, secs=secs+excluded.secs';
  return db.prepare(
    `INSERT INTO c2(kind,b,slug,d,cc,rg,dev,n,secs)
     SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]'),
            json_extract(value,'$[4]'),json_extract(value,'$[5]'),json_extract(value,'$[6]'),json_extract(value,'$[7]'),
            json_extract(value,'$[8]')
     FROM json_each(?1) WHERE true
     ON CONFLICT(kind,b,slug,d,cc,rg,dev) DO UPDATE SET ${set}`
  ).bind(JSON.stringify(rows));
}

export const HOUR = 3600;
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS c2 (
     kind TEXT NOT NULL, b INTEGER NOT NULL, slug TEXT NOT NULL,
     d TEXT NOT NULL DEFAULT '', cc TEXT NOT NULL DEFAULT '', rg TEXT NOT NULL DEFAULT '', dev TEXT NOT NULL DEFAULT '',
     n INTEGER NOT NULL DEFAULT 0, secs INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (kind,b,slug,d,cc,rg,dev)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)`,
  `CREATE TABLE IF NOT EXISTS cache (k TEXT PRIMARY KEY, t INTEGER NOT NULL, v TEXT NOT NULL)`,
];

let schemaOk = false;
export async function ensureSchema(db) {
  if (schemaOk) return;
  await db.batch(SCHEMA.map(s => db.prepare(s)));
  schemaOk = true;
}

// The list of activities (built by build.py into /assets/site-index.json), cached for an hour.
let INDEX = null, INDEX_AT = 0;
export async function siteIndex(env, url) {
  if (!INDEX || Date.now() - INDEX_AT > 3600e3) {
    try {
      const r = await env.ASSETS.fetch(new URL('/assets/site-index.json', url));
      if (r.ok) { INDEX = await r.json(); INDEX_AT = Date.now(); }
    } catch (e) {}
  }
  return INDEX || { units: [], activities: [] };
}

export async function notFound(env, request) {
  let body = 'Not found';
  try { const r = await env.ASSETS.fetch(new URL('/404.html', request.url)); if (r.ok) body = await r.text(); } catch (e) {}
  return new Response(body, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex, nofollow', 'cache-control': 'no-store' } });
}

// Dashboard: allowed only from these places, e.g. "US-AZ" or "US-AZ,US-CA" (Cloudflare variable DASHBOARD_ALLOWED_REGIONS).
export function allowedHere(cf, setting) {
  cf = cf || {};
  const here = (cf.country || '') + '-' + (cf.regionCode || '');
  const list = String(setting || 'US-AZ').split(',').map(x => x.trim().toUpperCase()).filter(Boolean);
  return !!cf.country && !!cf.regionCode && list.includes(here.toUpperCase());
}

