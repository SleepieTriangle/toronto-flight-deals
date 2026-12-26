// A stand-in for the fare API with invented prices, for tests and the preview.
const BASE = { NYC: 290, CHI: 310, YHZ: 330, YYT: 420, YYC: 390, YVR: 450, HNL: 1050, REK: 780, CMN: 1050, SYD: 2150, AKL: 2200 };
// A steady pseudo-random number from 0 to 1 for a piece of text.
const chance = text => { let h = 2166136261; for (const c of text) h = Math.imul(h ^ c.charCodeAt(), 16777619); h = Math.imul(h ^ h >>> 15, 2246822507); return ((h ^ h >>> 13) >>> 0) / 2 ** 32; };

export function sampleApi({ deals = {}, regions = { 3: 520, 7: 940, 10: 1520 }, minDays = {} } = {}) {
  return async url => {
    const q = url.searchParams, home = q.get('origin') !== 'YTO', code = q.get(home ? 'origin' : 'destination'), month = q.get('departure_at');
    const min = minDays[code] ?? 3, usual = BASE[code] ?? regions[min], data = [];
    if (q.get('one_way') === 'true') {
      for (let d = 1; d <= 28; d++) {
        const depart = `${month}-${String(d).padStart(2, '0')}`, key = code + home + depart, s = Date.parse(depart) / 1000 + 9 * 3600;
        if (chance(key) < 0.8) continue;
        const airline = ['AC', 'PD', 'AA', 'WS'][Math.floor(chance(depart + key) * 4)], ends = home ? code + 'YYZ' : 'YYZ' + code;
        data.push({ price: Math.round(usual * (0.55 + chance(key + 1) * 0.4)), airline, flight_number: 415, transfers: 0, return_transfers: 0, departure_at: `${depart}T09:00:00Z`, link: `/search/x?t=${airline}${s}${s + 5 * 3600}000300${ends}_x&more=1` });
      }
      return { ok: true, status: 200, json: async () => ({ success: true, currency: 'cad', data }) };
    }
    for (let d = 1; d <= 28; d += 2) {
      const depart = `${month}-${String(d).padStart(2, '0')}`, stay = min + Math.floor(chance(code + depart) * 8);
      const price = usual * (deals[code]?.[`${month}:${d}`] ?? 0.72 + chance(depart + code) * 0.6);
      const stays = url.pathname.endsWith('grouped_prices') ? [stay] : [min - 1, ...Array.from({ length: 24 }, (_, i) => min + i).filter(n => chance(depart + n) > 0.35)];
      for (const days of stays) {
        const back = new Date(Date.parse(depart) + days * 864e5).toISOString().slice(0, 10);
        const stops = chance(depart + code + days) > 0.6 ? 0 : 1, airline = ['AC', 'PD', 'AA', 'WS', 'DL', 'TS'][Math.floor(chance(code + days + depart) * 6)];
        if (q.get('direct') === 'true' && stops) continue;
        const via = stops ? 'YUL' : '';
        const leg = (day, hour, a, b) => { const s = Date.parse(day) / 1000 + hour * 3600; return `${s}${s + 5 * 3600}000300${a}${via}${b}`; };
        data.push({
          price: Math.round(price * (days === stay ? 1 : 1.03 + chance(back + depart) * 0.4)), airline, flight_number: 812, transfers: stops, return_transfers: stops,
          departure_at: `${depart}T18:30:00-05:00`, return_at: `${back}T11:00:00+00:00`,
          link: `/search/YTO${code}1?t=${airline}${leg(depart, 18.5, 'YYZ', code)}${leg(back, 11, code, 'YYZ')}_x&more=1`,
        });
      }
    }
    return { ok: true, status: 200, json: async () => ({ success: true, currency: 'cad', data }) };
  };
}
