import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { alertText, months, scan, toFare } from './scan.mjs';
import { sampleApi } from './sample-api.mjs';

const full = JSON.parse(await readFile('config.json', 'utf8'));
const pick = (...codes) => ({ ...full, destinations: full.destinations.filter(d => codes.includes(d.code)) });
const now = new Date('2027-01-10T12:00:00Z');
const opts = { token: 't', now, wait: async () => {}, log: () => {} };
const ticket = (days, price = 100) => ({ price, departure_at: '2027-02-01T09:00:00-05:00', return_at: new Date(Date.UTC(2027, 1, 1 + days)).toISOString(), link: '/search/x' });
const reply = (data, extra) => async () => ({ ok: true, status: 200, json: async () => ({ success: true, data, ...extra }) });

test('minimum stays match the brief', () => {
  const r = full.regions;
  assert.deepEqual([r.na.minDays, r.eu.minDays, r.as.minDays, r.af.minDays], [3, 7, 10, 10]);
  assert.equal(full.dealBelow, 0.5);
  for (const min of [3, 7, 10]) {
    assert.equal(toFare(ticket(min - 1), min, '2027-01-10'), null);
    assert.equal(toFare(ticket(min), min, '2027-01-10').days, min);
  }
});
test('drops one-way, departed and unpriced fares, and foreign links', () => {
  assert.equal(toFare({ ...ticket(5), return_at: '' }, 3, '2027-01-10'), null);
  assert.equal(toFare(ticket(5), 3, '2027-02-01'), null);
  assert.equal(toFare(ticket(5, 0), 3, '2027-01-10'), null);
  assert.equal(toFare({ ...ticket(5), link: '//evil.example/x' }, 3, '2027-01-10').url, null);
});
test('months roll over the year', () => assert.deepEqual(months(new Date('2026-12-31T23:00:00Z'), 3), ['2026-12', '2027-01', '2027-02']));

test('exactly half is not a deal, just under is', async () => {
  const history = { NYC: [{ d: '2027-01-09', n: 1e6, sum: 200e6 }] };
  const run = price => scan({ ...opts, config: pick('NYC'), history, fetch: reply({ a: ticket(4, price) }) });
  assert.equal((await run(101)).data.routes[0].dealCount, 0);
  assert.equal((await run(99)).data.routes[0].dealCount, 7);
});
test('no deals are called until enough fares are known', async () => {
  const { data } = await scan({ ...opts, config: { ...pick('NYC'), monthsAhead: 1 }, fetch: reply({ a: ticket(4, 1), b: ticket(4, 900) }) });
  assert.equal(data.routes[0].status, 'learning');
  assert.equal(data.routes[0].dealCount, 0);
});
test('alerts once, then again only for a real further drop or after a week', async () => {
  const at = async (cut, prev = {}, day = '10') => scan({ ...opts, now: new Date(`2027-01-${day}T12:00:00Z`), config: pick('LIS'), ...prev, fetch: sampleApi({ deals: { LIS: { '2027-03:9': cut } } }) });
  const one = await at(.4), two = await at(.4, one), three = await at(.3, two), four = await at(.3, three, '17');
  assert.deepEqual([one, two, three, four].map(r => r.fresh.length), [1, 0, 1, 1]);
  assert.match(alertText(one.fresh, 'me').title, /^Flight deal: Lisbon \$376$/);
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
