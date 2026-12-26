// Reads round-trip fares from Toronto, compares each with its route's average,
// and writes the site's data file, the price history and any new alert.
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const API = 'https://api.travelpayouts.com/aviasales/v3/';
const SITE = 'https://www.aviasales.com';
const DAY = 864e5;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isoDay = d => d.toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/** First and last departure dates that count. */
export const departureWindow = (now, config) =>
  [config.minWeeksAhead, config.maxWeeksAhead].map(w => isoDay(new Date(+now + w * 7 * DAY)));

/** Every calendar month, as YYYY-MM, that the two dates touch. */
export function months(from, to) {
  const list = [], d = new Date(from.slice(0, 7) + '-01');
  for (; isoDay(d) <= to; d.setUTCMonth(d.getUTCMonth() + 1)) list.push(isoDay(d).slice(0, 7));
  return list;
}

const CODE = /^[A-Z0-9]{2}$/;
const LEG = '(\\d{10})(\\d{10})(\\d{6})((?:[A-Z]{3}){2,})';
const ITINERARY = new RegExp(`^([A-Z0-9]{2})${LEG}(?:${LEG})?(?:_|$)`);

/**
 * The flights of a one-way or round trip. The booking link's "t" value holds, per
 * direction, the local departure and arrival (as if UTC), the minutes and the
 * airports. That format is not documented, so it is used only when it agrees with
 * the fare; otherwise the fare's own, thinner fields are used.
 */
export function itinerary(t, url) {
  const m = url && ITINERARY.exec(new URL(url).searchParams.get('t') ?? '');
  const local = s => new Date(s * 1000).toISOString().slice(0, 16);
  const starts = [t.departure_at, t.return_at].filter(Boolean);
  if (m) {
    const legs = [m.slice(2, 6), m.slice(6, 10)].filter(l => l[0]).map(([dep, arr, mins, path]) =>
      ({ dep: local(dep), arr: local(arr), mins: +mins, path: path.match(/.{3}/g), shift: (arr - dep) / 60 - mins }));
    const agrees = legs.length === starts.length && legs.every((l, i) =>
      l.mins > 0 && Math.abs(l.shift) <= 26 * 60 && l.shift % 15 === 0 && l.dep.slice(0, 10) === starts[i].slice(0, 10));
    if (agrees) return { seller: m[1], legs: legs.map(({ shift, ...l }) => l) };
  }
  const leg = (at, mins, stops) => ({ dep: at.slice(0, 16), arr: null, mins: mins > 0 ? mins : null, path: null, stops: stops ?? null });
  const thin = [leg(t.departure_at, t.duration_to, t.transfers)];
  if (t.return_at) thin.push(leg(t.return_at, t.duration_back, t.return_transfers));
  return { seller: null, legs: thin };
}

function bookingUrl(link) {
  if (typeof link !== 'string' || !link.startsWith('/')) return null;
  const url = new URL(link, SITE);
  return url.origin === SITE ? url.href : null;
}

const trim = url => url && url.split('&')[0];
const carrier = t => CODE.test(t.airline) ? t.airline : null;
const flightNumber = t => carrier(t) && /^\d{1,4}$/.test(t.flight_number) ? `${t.airline} ${t.flight_number}` : null;

/** One API ticket to a one-way flight, or null if it is a round trip or outside the dates. */
export function toOneWay(t, from, to) {
  const date = t?.departure_at?.slice?.(0, 10);
  if (t?.return_at || !/^\d{4}-\d\d-\d\d$/.test(date) || !(t.price > 0) || date < from || date > to) return null;
  const url = bookingUrl(t.link), { seller, legs } = itinerary(t, url);
  return { price: Math.round(t.price), date, airlines: [...new Set([carrier(t), seller].filter(Boolean))], flight: flightNumber(t), stops: t.transfers ?? 0, leg: legs[0], url: trim(url) };
}

/** Every trip that two one-way tickets can make within the stay limits. */
export function pairOneWays(out, back, minDays, maxDays) {
  const trips = [];
  for (const o of out) for (const b of back) {
    const days = daysBetween(o.date, b.date);
    if (days < minDays || days > maxDays) continue;
    trips.push({
      price: o.price + b.price, depart: o.date, return: b.date, days, airlines: [...new Set([...o.airlines, ...b.airlines])], flight: o.flight,
      stops: Math.max(o.stops, b.stops), legs: [o.leg, b.leg], url: null,
      split: [o, b].map(({ price, airlines, flight, url }) => ({ price, airlines, flight, url })),
    });
  }
  return trips;
}

/** One API ticket to our shape, or null if it breaks the trip rules. */
export function toFare(t, minDays, from, to) {
  const depart = t?.departure_at?.slice?.(0, 10), back = t?.return_at?.slice?.(0, 10);
  const day = /^\d{4}-\d\d-\d\d$/;
  if (!day.test(depart) || !day.test(back) || !(t.price > 0) || depart < from || depart > to) return null;
  const days = daysBetween(depart, back);
  if (!(days >= minDays)) return null;
  const url = bookingUrl(t.link), { seller, legs } = itinerary(t, url);
  return {
    price: Math.round(t.price), depart, return: back, days,
    airlines: [...new Set([carrier(t), seller].filter(Boolean))], flight: flightNumber(t),
    stops: Math.max(t.transfers ?? 0, t.return_transfers ?? 0),
    legs, url,
  };
}

async function getTickets(path, params, { fetch, token, config, wait }) {
  const url = new URL(path, API);
  url.search = new URLSearchParams({ origin: config.origin, currency: config.currency, market: config.market, ...params });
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

/** The cheapest fare for each distinct key, cheapest first. */
export function cheapestBy(fares, key) {
  const best = new Map();
  for (const f of fares) if (!(best.get(key(f))?.price <= f.price)) best.set(key(f), f);
  return [...best.values()].sort((a, b) => a.price - b.price || a.depart.localeCompare(b.depart));
}

/** 0: direct on a preferred airline, 1: other direct, 2: preferred with stops, 3: the rest. */
export function tier(fare, preferredAirlines) {
  const codes = preferredAirlines.flatMap(a => a.codes);
  const preferred = fare.airlines?.length > 0 && fare.airlines.every(c => codes.includes(c));
  return (fare.stops ? 2 : 0) + (preferred ? 0 : 1);
}
const byRank = (a, b) => a.tier - b.tier || a.price - b.price || a.depart.localeCompare(b.depart);

/** Average of every qualifying fare recorded for a route in the history window. */
export function average(entries) {
  const n = entries.reduce((s, e) => s + e.n, 0);
  return { n, avg: n ? entries.reduce((s, e) => s + e.sum, 0) / n : null };
}

export async function scan({ config, known = {}, history = {}, alerts = {}, token, now = new Date(), fetch = globalThis.fetch, wait = sleep, log = console.log }) {
  const today = isoDay(now), oldest = isoDay(new Date(now - config.historyDays * DAY));
  const [from, to] = departureWindow(now, config);
  const api = { fetch, token, config, wait };
  const calendars = {};
  const routes = [], fresh = [];
  let fareCount = 0, failed = 0;
  history = structuredClone(history); alerts = structuredClone(alerts);

  for (const dest of config.destinations) {
    const minDays = config.regions[dest.region].minDays;
    const found = [], out = [], back = [], lastBack = isoDay(new Date(Date.parse(to) + config.maxDays * DAY));
    const ranks = f => ({ ...f, tier: tier(f, config.preferredAirlines) });
    const oneWay = (from, to, month) => getTickets('prices_for_dates', { origin: from, destination: to, departure_at: month, one_way: true, direct: false, unique: false, sorting: 'price', limit: 1000, page: 1 }, api).catch(e => {
      if (e.fatal) throw e;
      log(`${dest.city} ${month} one-way: ${e.message}`);
      return []; // An extra: losing it must not cost the month's round trips.
    });
    let error = null;
    for (const month of months(from, lastBack)) {
      try {
        // The cheapest trip per departure day, the same for direct flights, and more return dates.
        const leaving = month <= to.slice(0, 7);
        const [home, away, ...raw] = await Promise.all([
          oneWay(dest.code, config.origin, month),
          leaving ? oneWay(config.origin, dest.code, month) : [],
          ...(leaving ? [
            getTickets('grouped_prices', { destination: dest.code, group_by: 'departure_at', departure_at: month, min_trip_duration: minDays, max_trip_duration: config.maxDays }, api),
            getTickets('grouped_prices', { destination: dest.code, group_by: 'departure_at', departure_at: month, direct: true, min_trip_duration: minDays, max_trip_duration: config.maxDays }, api),
            getTickets('prices_for_dates', { destination: dest.code, departure_at: month, one_way: false, direct: false, unique: false, sorting: 'price', limit: 1000, page: 1 }, api),
          ] : []),
        ]);
        out.push(...away.map(t => toOneWay(t, from, to)).filter(Boolean));
        back.push(...home.map(t => toOneWay(t, from, lastBack)).filter(Boolean));
        found.push(...raw.flat().map(t => toFare(t, minDays, from, to)).filter(f => f && f.days <= config.maxDays).map(ranks));
      } catch (e) {
        if (e.fatal) throw e;
        error = e.message;
        log(`${dest.city} ${month}: ${e.message}`);
      }
      await wait(400);
    }
    if (error) failed++;
    const fares = cheapestBy(found, f => f.depart);
    fareCount += fares.length;
    // Two one-way tickets open up many more return days. They can be deals, but stay
    // out of the average, which is about round-trip tickets.
    const daily = list => cheapestBy(list.map(f => ranks({ ...f, depart: f.date })), f => f.date + f.tier);
    const trips = [...found, ...pairOneWays(daily(out), daily(back), minDays, config.maxDays).map(ranks)];
    const cheapest = cheapestBy(trips, f => f.depart)[0];
    // One fare per pair of dates and rank, so a dearer direct flight is not lost.
    const pair = f => f.depart + f.return + f.tier;
    // Links here keep only the itinerary, which keeps the files small.
    const current = cheapestBy(trips, pair).map(f => ({ ...f, url: trim(f.url), seen: today }));
    // The source forgets a date pair after about two days, so recent ones are carried over.
    const pairs = new Set(current.map(pair)), since = isoDay(new Date(now - config.calendarDays * DAY));
    const older = (known[dest.code] ?? []).map(ranks).filter(f => f.seen >= since && f.depart >= from && f.depart <= to && f.days >= minDays && !pairs.has(pair(f)));
    calendars[dest.code] = [...current, ...older];

    // One entry a day, so that several scans a day don't weigh more than one.
    const past = (history[dest.code] ?? []).filter(e => e.d > oldest);
    const kept = fares.length ? past.filter(e => e.d !== today) : past;
    if (fares.length) kept.push({ d: today, n: fares.length, sum: fares.reduce((s, f) => s + f.price, 0) });
    history[dest.code] = kept;

    const { n, avg } = average(kept);
    const ready = n >= config.minSamples;
    const ranked = cheapestBy(trips, f => f.depart + f.tier).sort(byRank);
    const direct = cheapestBy(ranked.filter(f => !f.stops), f => f.depart)[0];
    // Always lists the cheapest fare and the cheapest direct one, then fills up by rank.
    const listed = [...new Set([cheapest, direct, ...ranked])].filter(Boolean).slice(0, 6).sort(byRank);
    const under = ready ? ranked.filter(f => f.price < avg * config.dealBelow) : [];
    const route = {
      ...dest, minDays, samples: n, avg: avg && Math.round(avg),
      status: !trips.length ? (error ? 'error' : 'none') : ready ? 'ok' : 'learning',
      low: cheapest?.price ?? null, direct: direct?.price ?? null,
      fares: listed, deals: under.slice(0, 5), dealCount: under.length,
    };
    routes.push(route);

    if (under.length) {
      const last = alerts[dest.code], best = under[0].tier;
      if (!last || daysBetween(last.d, today) >= config.realertDays || cheapest.price <= last.price * (1 - config.realertDrop) || best < (last.tier ?? 3)) {
        alerts[dest.code] = { d: today, price: cheapest.price, tier: best };
        fresh.push(route);
      }
    }
  }
  if (!fareCount) throw new Error('No fares came back for any route, so the site was left as it was');
  const regions = config.regions;
  const data = { generatedAt: now.toISOString(), currency: config.currency, dealBelow: config.dealBelow, minSamples: config.minSamples, maxDays: config.maxDays, calendarDays: config.calendarDays, preferred: config.preferredAirlines.map(a => a.name), historyDays: config.historyDays, minWeeksAhead: config.minWeeksAhead, maxWeeksAhead: config.maxWeeksAhead, regions, routes };
  const everything = Object.values(calendars).flat(), inTier = t => everything.filter(f => f.tier === t).length;
  log(`${inTier(0)} direct on preferred airlines, ${inTier(1)} other direct, ${inTier(2)} preferred with stops, ${inTier(3)} other`);
  log(`${everything.filter(f => f.split).length} date pairs from two one-way tickets`);
  log(`${fareCount} fares, ${Object.values(calendars).flat().length} date pairs (${Object.values(calendars).flat().filter(f => f.seen < today).length} from earlier days), ${routes.filter(r => r.dealCount).length} routes with deals, ${fresh.length} new, ${failed} routes with errors`);
  return { data, calendars, history, alerts, fresh };
}

export function alertText(fresh, owner, preferredAirlines = []) {
  const airline = c => preferredAirlines.find(a => a.codes.includes(c))?.name ?? c;
  const pct = r => Math.round((1 - r.deals[0].price / r.avg) * 100);
  const top = [...fresh].sort((a, b) => a.deals[0].tier - b.deals[0].tier || pct(b) - pct(a));
  const title = top.slice(0, 3).map(r => `${r.city} $${r.deals[0].price}`).join(', ') + (top.length > 3 ? ` and ${top.length - 3} more` : '');
  const lines = top.map(r => {
    const f = r.deals[0];
    return `### ${r.city}: $${f.price} CAD round trip\n${pct(r)}% below the $${r.avg} average. Leaves ${f.depart}, returns ${f.return} (${f.days} days), ${f.stops ? `up to ${f.stops} stop${f.stops > 1 ? 's' : ''} each way` : 'direct'}${f.airlines.length ? `, on ${[...new Set(f.airlines.map(airline))].join(' and ')}` : ''}.${f.split ? ` This is two one-way tickets: ${f.split.map((s, i) => `${s.url ? `[${i ? 'back' : 'out'}](${s.url})` : i ? 'back' : 'out'} $${s.price}`).join(' and ')}.` : ''}${f.url ? ` [See this fare](${f.url})` : ''}`;
  });
  return { title: `Flight deal: ${title}`, body: `${lines.join('\n\n')}\n\nFares were seen in the last few days and can sell out. Check the price before planning around it.${owner ? `\n\n@${owner}` : ''}\n` };
}

const readCalendars = async (dir, codes) => Object.fromEntries(await Promise.all(codes.map(async c => {
  const list = await readFile(`${dir}/${c}.json`, 'utf8').then(JSON.parse).catch(() => []);
  return [c, Array.isArray(list) ? list : []];
})));

const readJson = async (p, fallback) => {
  try { return JSON.parse(await readFile(p, 'utf8')); }
  catch (e) { if (fallback && e.code === 'ENOENT') return fallback; throw e; }
};

export async function writeCalendars(dir, calendars) {
  await mkdir(dir, { recursive: true });
  for (const [code, fares] of Object.entries(calendars)) await writeFile(`${dir}/${code}.json`, JSON.stringify(fares));
}

async function main() {
  const token = process.env.TRAVELPAYOUTS_TOKEN;
  if (!token) throw new Error('TRAVELPAYOUTS_TOKEN is not set. See README.md, step 2.');
  const config = await readJson('config.json');
  const out = await scan({
    token, config, known: await readCalendars('public/calendar', config.destinations.map(d => d.code)),
    history: await readJson('state/history.json', {}), alerts: await readJson('state/alerts.json', {}),
  });
  await writeFile('public/data.json', JSON.stringify(out.data));
  await writeCalendars('public/calendar', out.calendars);
  await writeFile('state/history.json', JSON.stringify(out.history));
  await writeFile('state/alerts.json', JSON.stringify(out.alerts));
  await rm('alert.json', { force: true });
  if (out.fresh.length) await writeFile('alert.json', JSON.stringify(alertText(out.fresh, process.env.GITHUB_REPOSITORY_OWNER, config.preferredAirlines)));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main().catch(e => { console.error(e.message); process.exit(1); });
