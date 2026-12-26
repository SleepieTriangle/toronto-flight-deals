// Writes invented fares to preview/ so the page can be seen without a token.
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { departureWindow, months, scan, writeCalendars } from './scan.mjs';
import { sampleApi } from './sample-api.mjs';
const config = JSON.parse(await readFile('config.json', 'utf8'));
const m = months(...departureWindow(new Date(), config));
const deals = { LIS: { [`${m[2]}:9`]: .43, [`${m[2]}:11`]: .47 }, TYO: { [`${m[4]}:5`]: .41 }, CUN: { [`${m[1]}:15`]: .38, [`${m[1]}:17`]: .44, [`${m[2]}:3`]: .46 }, CMN: { [`${m[3]}:7`]: .45 }, YVR: { [`${m[1]}:21`]: .46 } };
const minDays = Object.fromEntries(config.destinations.map(d => [d.code, config.regions[d.region].minDays]));
const { data, calendars } = await scan({ config, token: 'sample', fetch: sampleApi({ deals, minDays }), wait: async () => {} });
await mkdir('preview', { recursive: true });
await writeCalendars('preview/calendar', calendars);
for (const f of ['index.html', 'names.js']) await cp(`public/${f}`, `preview/${f}`);
await writeFile('preview/data.json', JSON.stringify({ ...data, sample: true }));
