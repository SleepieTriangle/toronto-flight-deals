// A stand-in for the fare API with invented prices, for tests and the preview.
export function sampleApi({ deals = {}, seed = 7 } = {}) {
  let s = seed;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const base = { NYC: 290, CHI: 310, YHZ: 330, YYT: 420, YYC: 390, YVR: 450, HNL: 1050, REK: 780, CMN: 1050, SYD: 2150, AKL: 2200 };
  return async url => {
    const q = url.searchParams, code = q.get('destination'), month = q.get('departure_at'), min = +q.get('min_trip_duration');
    const usual = base[code] ?? ({ 3: 520, 7: 940, 10: 1520 })[min];
    const data = {};
    for (let d = 1; d <= 28; d += 2) {
      const depart = `${month}-${String(d).padStart(2, '0')}`;
      const back = new Date(Date.parse(depart) + (min + Math.floor(rnd() * 8)) * 864e5).toISOString().slice(0, 10);
      const cut = deals[code]?.[`${month}:${d}`] ?? deals[code]?.['*:' + d];
      const stops = min === 3 ? Math.floor(rnd() * 2) : 1;
      data[depart] = {
        price: Math.round(usual * (cut ?? 0.72 + rnd() * 0.6)), airline: 'AC', transfers: stops, return_transfers: stops,
        departure_at: `${depart}T18:30:00-05:00`, return_at: `${back}T11:00:00+00:00`, link: `/search/YTO${code}1`,
      };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, currency: 'cad', data }) };
  };
}
