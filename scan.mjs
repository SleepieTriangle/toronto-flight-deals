// Reads round-trip fares from Toronto, compares each with its route's average,
// and writes the site's data file, the price history and any new alert.
import { readFile, writeFile, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const API = 'https://api.travelpayouts.com/aviasales/v3/grouped_prices';
const SITE = 'https://www.aviasales.com';
const DAY = 864e5;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isoDay = d => d.toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

export function months(now, count) {
  return Array.from({ length: count }, (_, i) =>
    isoDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1))).slice(0, 7));
}

function bookingUrl(link) {
  if (typeof link !== 'string' || !link.startsWith('/')) return null;
  const url = new URL(link, SITE);
  return url.origin === SITE ? url.href : null;
}

/** One API ticket to our shape, or null if it breaks the trip rules. */
export function toFare(t, minDays, today) {
  const depart = t?.departure_at?.slice?.(0, 10), back = t?.return_at?.slice?.(0, 10);
  const day = /^\d{4}-\d\d-\d\d$/;
  if (!day.test(depart) || !day.test(back) || !(t.price > 0) || depart <= today) return null;
  const days = daysBetween(depart, back);
  if (!(days >= minDays)) return null;
  return {
    price: Math.round(t.price), depart, return: back, days,
    airline: /^[A-Z0-9]{2,3}$/.test(t.airline) ? t.airline : null,
    stops: Math.max(t.transfers ?? 0, t.return_transfers ?? 0),
    url: bookingUrl(t.link),
  };
}

async function getMonth({ fetch, token, config, dest, minDays, month, wait }) {
  const url = new URL(API);
  url.search = new URLSearchParams({
    origin: config.origin, destination: dest.code, group_by: 'departure_at', departure_at: month,
    min_trip_duration: minDays, max_trip_duration: config.maxDays,
    currency: config.currency, market: config.market,
  });
  for (let attempt = 1; ; attempt++) {
    let res, body;
    try {
      res = await fetch(url, { headers: { 'X-Access-Token': token }, signal: AbortSignal.timeout(20000) });
      body = await res.json().catch(() => null);
    } catch (e) {
      if (attempt >= 3) throw e;
      await wait(2000 * attempt);
      continue;
    }
    if (res.status === 401 || res.status === 403)
      throw Object.assign(new Error('Travelpayouts rejected the token'), { fatal: true });
    if ((res.status === 429 || res.status >= 500) && attempt < 3) { await wait(20000 * attempt); continue; }
    if (!res.ok || !body || body.success === false) throw new Error(body?.error || `HTTP ${res.status}`);
    if (body.currency && body.currency.toLowerCase() !== config.currency)
      throw Object.assign(new Error(`Asked for ${config.currency}, got ${body.currency}`), { fatal: true });
    return Object.values(body.data ?? {});
  }
}

/** Average of every qualifying fare recorded for a route in the history window. */
export function average(entries) {
  const n = entries.reduce((s, e) => s + e.n, 0);
  return { n, avg: n ? entries.reduce((s, e) => s + e.sum, 0) / n : null };
}

export async function scan({ config, history = {}, alerts = {}, token, now = new Date(), fetch = globalThis.fetch, wait = sleep, log = console.log }) {
  const today = isoDay(now), oldest = isoDay(new Date(now - config.historyDays * DAY));
  const routes = [], fresh = [];
  let fareCount = 0, failed = 0;
  history = structuredClone(history); alerts = structuredClone(alerts);

  for (const dest of config.destinations) {
    const minDays = config.regions[dest.region].minDays;
    const fares = [];
    let error = null;
    for (const month of months(now, config.monthsAhead)) {
      try {
        const raw = await getMonth({ fetch, token, config, dest, minDays, month, wait });
        fares.push(...raw.map(t => toFare(t, minDays, today)).filter(Boolean));
      } catch (e) {
        if (e.fatal) throw e;
        error = e.message;
        log(`${dest.city} ${month}: ${e.message}`);
      }
      await wait(150);
    }
    if (error) failed++;
    fareCount += fares.length;
    fares.sort((a, b) => a.price - b.price || a.depart.localeCompare(b.depart));

    // One entry a day, so that several scans a day don't weigh more than one.
    const past = (history[dest.code] ?? []).filter(e => e.d > oldest);
    const kept = fares.length ? past.filter(e => e.d !== today) : past;
    if (fares.length) kept.push({ d: today, n: fares.length, sum: fares.reduce((s, f) => s + f.price, 0) });
    history[dest.code] = kept;

    const { n, avg } = average(kept);
    const ready = n >= config.minSamples;
    const under = ready ? fares.filter(f => f.price < avg * config.dealBelow) : [];
    const route = {
      ...dest, minDays, samples: n, avg: avg && Math.round(avg),
      status: !fares.length ? (error ? 'error' : 'none') : ready ? 'ok' : 'learning',
      best: fares[0] ?? null, deals: under.slice(0, 5), dealCount: under.length,
    };
    routes.push(route);

    if (under.length) {
      const last = alerts[dest.code];
      if (!last || daysBetween(last.d, today) >= config.realertDays || under[0].price <= last.price * (1 - config.realertDrop)) {
        alerts[dest.code] = { d: today, price: under[0].price };
        fresh.push(route);
      }
    }
  }
  if (!fareCount) throw new Error('No fares came back for any route, so the site was left as it was');
  const regions = config.regions;
  const data = { generatedAt: now.toISOString(), currency: config.currency, dealBelow: config.dealBelow, minSamples: config.minSamples, historyDays: config.historyDays, monthsAhead: config.monthsAhead, regions, routes };
  log(`${fareCount} fares, ${routes.filter(r => r.dealCount).length} routes with deals, ${fresh.length} new, ${failed} routes with errors`);
  return { data, history, alerts, fresh };
}

export function alertText(fresh, owner) {
  const pct = r => Math.round((1 - r.deals[0].price / r.avg) * 100);
  const top = [...fresh].sort((a, b) => pct(b) - pct(a));
  const title = top.slice(0, 3).map(r => `${r.city} $${r.deals[0].price}`).join(', ') + (top.length > 3 ? ` and ${top.length - 3} more` : '');
  const lines = top.map(r => {
    const f = r.deals[0];
    return `### ${r.city}: $${f.price} CAD round trip\n${pct(r)}% below the $${r.avg} average. Leaves ${f.depart}, returns ${f.return} (${f.days} days), ${f.stops ? `up to ${f.stops} stop${f.stops > 1 ? 's' : ''} each way` : 'nonstop'}.${f.url ? ` [See this fare](${f.url})` : ''}`;
  });
  return { title: `Flight deal: ${title}`, body: `${lines.join('\n\n')}\n\nFares were seen in the last few days and can sell out. Check the price before planning around it.${owner ? `\n\n@${owner}` : ''}\n` };
}

const readJson = async (p, fallback) => {
  try { return JSON.parse(await readFile(p, 'utf8')); }
  catch (e) { if (fallback && e.code === 'ENOENT') return fallback; throw e; }
};

async function main() {
  const token = process.env.TRAVELPAYOUTS_TOKEN;
  if (!token) throw new Error('TRAVELPAYOUTS_TOKEN is not set. See README.md, step 2.');
  const out = await scan({
    token, config: await readJson('config.json'),
    history: await readJson('state/history.json', {}), alerts: await readJson('state/alerts.json', {}),
  });
  await writeFile('public/data.json', JSON.stringify(out.data));
  await writeFile('state/history.json', JSON.stringify(out.history));
  await writeFile('state/alerts.json', JSON.stringify(out.alerts));
  await rm('alert.json', { force: true });
  if (out.fresh.length) await writeFile('alert.json', JSON.stringify(alertText(out.fresh, process.env.GITHUB_REPOSITORY_OWNER)));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main().catch(e => { console.error(e.message); process.exit(1); });
