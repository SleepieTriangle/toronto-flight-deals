import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pairOneWays, toOneWay, alertText, tier, departureWindow, itinerary, months, scan, toFare } from './scan.mjs';
import { sampleApi } from './sample-api.mjs';

const full = JSON.parse(await readFile('config.json', 'utf8'));
const pick = (...codes) => ({ ...full, destinations: full.destinations.filter(d => codes.includes(d.code)) });
const now = new Date('2027-01-10T12:00:00Z');
const opts = { token: 't', now, wait: async () => {}, log: () => {} };
const ticket = (days, price = 100) => ({ price, departure_at: '2027-02-01T09:00:00-05:00', return_at: new Date(Date.UTC(2027, 1, 1 + days)).toISOString(), link: '/search/x' });
const win = departureWindow(now, full);
const reply = (data, extra) => async () => ({ ok: true, status: 200, json: async () => ({ success: true, data, ...extra }) });

test('minimum stays match the brief', () => {
  const r = full.regions;
  assert.deepEqual([r.na.minDays, r.eu.minDays, r.as.minDays, r.af.minDays], [3, 7, 10, 10]);
  assert.equal(full.dealBelow, 0.5);
  for (const min of [3, 7, 10]) {
    assert.equal(toFare(ticket(min - 1), min, ...win), null);
    assert.equal(toFare(ticket(min), min, ...win).days, min);
  }
});
test('drops one-way, departed and unpriced fares, and foreign links', () => {
  assert.equal(toFare({ ...ticket(5), return_at: '' }, 3, ...win), null);
  assert.equal(toFare(ticket(5), 3, '2027-02-02', win[1]), null);
  assert.equal(toFare(ticket(5, 0), 3, ...win), null);
  assert.equal(toFare({ ...ticket(5), link: '//evil.example/x' }, 3, ...win).url, null);
});
test('months roll over the year', () => assert.deepEqual(months('2026-12-31', '2027-02-01'), ['2026-12', '2027-01', '2027-02']));

test('exactly half is not a deal, just under is', async () => {
  const history = { NYC: [{ d: '2027-01-09', n: 1e6, sum: 200e6 }] };
  const run = price => scan({ ...opts, config: pick('NYC'), history, fetch: reply({ a: ticket(4, price) }) });
  assert.equal((await run(101)).data.routes[0].dealCount, 0);
  assert.equal((await run(99)).data.routes[0].dealCount, 1);
});
test('no deals are called until enough fares are known', async () => {
  const { data } = await scan({ ...opts, config: { ...pick('NYC'), maxWeeksAhead: 4 }, fetch: reply({ a: ticket(4, 1), b: ticket(4, 900) }) });
  assert.equal(data.routes[0].status, 'learning');
  assert.equal(data.routes[0].dealCount, 0);
});
test('alerts once, then again only for a real further drop or after a week', async () => {
  const at = async (cut, prev = {}, day = '10') => scan({ ...opts, now: new Date(`2027-01-${day}T12:00:00Z`), config: pick('LIS'), ...prev, fetch: sampleApi({ minDays: { LIS: 7 }, deals: { LIS: { '2027-03:9': cut } } }) });
  const one = await at(.4), two = await at(.4, one), three = await at(.3, two), four = await at(.3, three, '17');
  assert.deepEqual([one, two, three, four].map(r => r.fresh.length), [1, 0, 1, 1]);
  assert.match(alertText(one.fresh, 'me').title, /^Flight deal: Lisbon \$413$/);
});
test('repeat scans in a day do not pile up, and old history expires', async () => {
  const history = { NYC: [{ d: '2026-09-01', n: 5, sum: 5 }] };
  const a = await scan({ ...opts, config: pick('NYC'), history, fetch: sampleApi() });
  const b = await scan({ ...opts, config: pick('NYC'), history: a.history, fetch: sampleApi() });
  assert.equal(b.history.NYC.length, 1);
});
test('bad token, wrong currency and an empty scan all stop the run', async () => {
  const go = fetch => scan({ ...opts, config: pick('NYC'), fetch });
  await assert.rejects(go(async () => ({ ok: false, status: 401, json: async () => ({}) })), /token/);
  await assert.rejects(go(reply({ a: ticket(4) }, { currency: 'rub' })), /rub/);
  await assert.rejects(go(reply({})), /No fares/);
});
test('one failing route does not sink the rest', async () => {
  const good = sampleApi();
  const { data } = await scan({ ...opts, config: pick('NYC', 'LON'), fetch: async u => { if (u.searchParams.get('destination') === 'LON') throw new Error('down'); return good(u); } });
  assert.deepEqual(data.routes.map(r => r.status), ['ok', 'error']);
});
test('only departures 1 to 30 weeks away count, both ends included', () => {
  assert.deepEqual(win, ['2027-01-17', '2027-08-08']);
  const leaves = d => toFare({ price: 100, departure_at: `${d}T09:00:00-05:00`, return_at: '2027-08-30T09:00:00Z', link: '/x' }, 3, ...win);
  assert.deepEqual(['2027-01-16', '2027-01-17', '2027-08-08', '2027-08-09'].map(d => !!leaves(d)), [false, true, true, false]);
});
test('reads both flights from a real booking link', () => {
  const link = t => `https://www.aviasales.com/search/YTO3101LON11021?t=${t}`;
  const fare = { departure_at: '2027-01-31T17:40:00-05:00', return_at: '2027-02-11T14:21:00Z', duration_to: 1130, transfers: 1 };
  const t = 'FI18014244001801510200001130YYZKEFLHR18023469001802369700000680LGWKEFYYZ_d6b8_39035';
  const { seller, legs } = itinerary(fare, link(t));
  assert.equal(seller, 'FI');
  assert.deepEqual(legs[0], { dep: '2027-01-31T19:40', arr: '2027-02-01T19:30', mins: 1130, path: ['YYZ', 'KEF', 'LHR'] });
  assert.deepEqual(legs[1].path, ['LGW', 'KEF', 'YYZ']);
  for (const bad of ['', 'FI123', t.replace('001130', '001131')])
    assert.deepEqual(itinerary(fare, link(bad)).legs[0], { dep: '2027-01-31T17:40', arr: null, mins: 1130, path: null, stops: 1 });
});
test('the calendar holds the cheapest fare for each pair of dates', async () => {
  const { data, calendars } = await scan({ ...opts, config: pick('LIS'), fetch: sampleApi({ minDays: { LIS: 7 } }) });
  const list = calendars.LIS, pairs = list.map(f => f.depart + f.return), first = data.routes[0].fares[0];
  assert.equal(new Set(list.map(f => f.depart + f.return + f.tier)).size, pairs.length);
  assert.ok(list.every(f => f.days >= 7 && f.days <= full.maxDays && f.depart >= win[0] && f.depart <= win[1]));
  assert.ok(list.filter(f => f.depart === first.depart).length > 5);
  assert.equal(list[0].price, data.routes[0].low);
  assert.ok(list[0].legs[0].arr && !list[0].url.includes('&'));
});
test('the calendar keeps recent date pairs the source has dropped', async () => {
  const old = (depart, back, seen, price = 50) => ({ depart, return: back, seen, price, days: 9 });
  const known = { LIS: [old('2027-03-02', '2027-03-11', '2027-01-04'), old('2027-03-03', '2027-03-12', '2027-01-02'), old('2027-01-12', '2027-01-21', '2027-01-09'), old('2027-02-01', '2027-02-10', '2027-01-09')] };
  const { data, calendars } = await scan({ ...opts, config: pick('LIS'), known, fetch: reply({ a: ticket(9, 700) }) });
  assert.deepEqual(calendars.LIS.map(f => [f.depart, f.price, f.seen]), [['2027-02-01', 700, '2027-01-10'], ['2027-03-02', 50, '2027-01-04']]);
  assert.deepEqual(data.routes[0].fares.map(f => f.price), [700]);
});
test('ranks direct flights first, then preferred airlines, and keeps the cheapest', async () => {
  const rank = (stops, ...airlines) => tier({ stops, airlines }, full.preferredAirlines);
  assert.deepEqual([rank(0, 'AC'), rank(0, 'PD'), rank(0, 'AA'), rank(0, 'WS'), rank(1, 'AC', 'PD'), rank(1, 'AA', 'GF'), rank(1)], [0, 0, 0, 1, 2, 3, 3]);
  const t = (price, airline, transfers) => ({ ...ticket(9, price), airline, transfers });
  const many = Array.from({ length: 6 }, (_, i) => ({ ...t(500 + i, 'AC', 0), departure_at: `2027-02-0${i + 2}T09:00:00-05:00`, return_at: '2027-02-20T09:00:00Z' }));
  const { data, calendars } = await scan({ ...opts, config: pick('NYC'), fetch: reply([t(300, 'DL', 1), t(400, 'WS', 0), t(450, 'AA', 1), ...many]) });
  const [route] = data.routes;
  assert.deepEqual(route.fares.map(f => f.price), [500, 501, 502, 503, 400, 300]);
  assert.deepEqual([route.low, route.direct], [300, 400]);
  assert.equal(calendars.NYC.length, 9);
});
test('a half-price direct flight on a preferred airline leads the alert', async () => {
  const history = { NYC: [{ d: '2027-01-09', n: 1e6, sum: 1000e6 }] };
  const t = (price, airline, transfers) => ({ ...ticket(9, price), airline, transfers });
  const run = (list, alerts) => scan({ ...opts, config: pick('NYC'), history, alerts, fetch: reply(list) });
  const first = await run([t(300, 'DL', 1)]), then = await run([t(300, 'DL', 1), t(420, 'PD', 0)], first.alerts);
  assert.equal(then.fresh.length, 1);
  assert.match(alertText(then.fresh, 'me', full.preferredAirlines).body, /\$420 CAD[\s\S]*direct, on Porter/);
  assert.equal((await run([t(300, 'DL', 1), t(420, 'PD', 0)], then.alerts)).fresh.length, 0);
});
test('two one-way tickets make extra trips within the stay limits', () => {
  const real = { price: 126, airline: 'PD', flight_number: '606', transfers: 0, departure_at: '2027-02-08T17:55:00-05:00', link: '/search/NYC0802YTO1?t=PD18021093001802115480000103LGAYYZ_9de6&x=1' };
  const one = toOneWay(real, ...win);
  assert.deepEqual(one.leg, { dep: '2027-02-08T17:55', arr: '2027-02-08T19:38', mins: 103, path: ['LGA', 'YYZ'] });
  assert.equal(toOneWay({ ...real, return_at: '2027-02-12T10:00:00Z' }, ...win), null);
  const out = ['2027-02-01', '2027-02-06'].map(date => ({ ...one, date, price: 100, airlines: ['WS'] }));
  const [trip, ...others] = pairOneWays(out, [one], 3, 60);
  assert.equal(others.length, 0);
  assert.deepEqual([trip.price, trip.days, trip.airlines, trip.split.map(s => s.price)], [226, 7, ['WS', 'PD'], [100, 126]]);
});
test('one-way pairs fill the calendar without changing the average', async () => {
  const api = sampleApi({ minDays: { LIS: 7 } }), base = { ...opts, config: pick('LIS') };
  const some = await scan({ ...base, fetch: async u => u.searchParams.get('one_way') === 'true' ? { ok: true, status: 200, json: async () => ({ success: true, data: [] }) } : api(u) });
  const all = await scan({ ...base, fetch: api });
  assert.equal(all.data.routes[0].avg, some.data.routes[0].avg);
  assert.ok(all.calendars.LIS.length > some.calendars.LIS.length);
  assert.ok(all.calendars.LIS.filter(f => f.split).every(f => f.days >= 7 && f.days <= 60 && f.price === f.split[0].price + f.split[1].price));
});
test('a failed one-way lookup does not cost the round trips', async () => {
  const api = sampleApi({ minDays: { LIS: 7 } });
  const { data, calendars } = await scan({ ...opts, config: pick('LIS'), fetch: async u => u.searchParams.get('one_way') === 'true' ? { ok: false, status: 429, json: async () => null } : api(u) });
  assert.notEqual(data.routes[0].status, 'error');
  assert.ok(calendars.LIS.length && calendars.LIS.every(f => !f.split));
});
