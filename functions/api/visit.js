// Receives one small message when a student leaves an activity page (sent by counter/tracker.js).
// Stores only counts: activity, sections finished, mode switches, active time, state/country, device type.
import { B15, BOT, device, place, DETAIL, upsert, ensureSchema, siteIndex } from '../../lib/common.js';
import { maybeCollect } from '../../lib/collect.js';

const BINS = [[60, '0-1 min'], [180, '1-3 min'], [300, '3-5 min'], [600, '5-10 min'], [1200, '10-20 min'],
              [1800, '20-30 min'], [2700, '30-45 min'], [3600, '45-60 min'], [Infinity, '60+ min']];

export async function onRequestPost(ctx) {
  const { request, env } = ctx;
  const done = new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  try {
    if (!env.DB) return done;
    const ua = request.headers.get('user-agent') || '';
    if (BOT.test(ua)) return done;
    if ((+request.headers.get('content-length') || 0) > 2048) return done;
    const text = await request.text();
    if (text.length > 2048) return done;
    const j = JSON.parse(text);
    const slug = String(j.s || '');
    if (!/^[a-z0-9-]{2,60}$/.test(slug)) return done;
    const idx = await siteIndex(env, request.url);
    if (!idx.activities.some(a => a.slug === slug)) return done;

    const { cc, rg } = place(request.cf);
    const dev = device(ua);
    const b = Math.floor(Date.now() / 1000 / B15) * B15;
    const t = Math.max(0, Math.min(10800, Math.round(+j.t || 0)));
    const rows = [];
    if (j.v === 1) {
      const tt = Math.max(0, Math.min(10800, Math.round(+j.tt || t)));
      const bin = BINS.find(x => tt < x[0])[1];
      rows.push([B15, b, 'bc', 'visit', slug, bin, cc, rg, dev, 1, t]);
    } else if (t > 0) {
      rows.push([B15, b, 'bc', 'visit', slug, 'more', cc, rg, dev, 0, t]); // extra minutes after coming back to the tab
    }
    const uniq = a => [...new Set((Array.isArray(a) ? a : []).map(String))].filter(x => DETAIL.test(x));
    uniq(j.k).slice(0, 20).forEach(d => rows.push([B15, b, 'bc', 'ms', slug, d, cc, rg, dev, 1, 0]));
    uniq(j.m).slice(0, 10).forEach(d => rows.push([B15, b, 'bc', 'mode', slug, d, cc, rg, dev, 1, 0]));
    if (rows.length) {
      await ensureSchema(env.DB);
      await upsert(env.DB, rows, 'add').run();
    }
    ctx.waitUntil(maybeCollect(env, request.url).catch(() => {}));
  } catch (e) {}
  return done;
}

export async function onRequest() {
  return new Response(null, { status: 405, headers: { allow: 'POST' } });
}
