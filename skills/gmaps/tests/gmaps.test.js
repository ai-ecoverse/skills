import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { is, ok } from 'tst';
import { run as runScript } from './run.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FIX = (name) => readFileSync(path.join(__dirname, 'fixtures', `${name}.txt`), 'utf8');
/** Decode the pb parameter of a recorded request URL. */
function pbOf(url) {
  return new URL(url).searchParams.get('pb');
}

/** Mode code inside `!20m2!1e<n>!2e3`. */
function modeOf(url) {
  return Number(pbOf(url).match(/!20m2!1e(\d)!2e3/)[1]);
}

const HANG = Symbol('never answers');

async function run(argv, serve = () => 'walking', env = {}) {
  const urls = [];
  const fetch = async (url, { signal } = {}) => {
    urls.push(String(url));
    const r = serve(String(url));
    if (r === HANG)
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    const res = typeof r === 'object' ? r : { body: /^[a-z]+$/.test(r) ? FIX(r) : r };
    const status = res.status === undefined ? 200 : res.status;
    return { ok: status < 300, status, text: async () => res.body };
  };
  const r = await runScript('scripts/gmaps.jsh', argv, { env, fetch });
  return { ...r, urls };
}

const O = 'Levelingstraße 2, 81673 München';
const D = 'August-Everding-Straße 24, 81671 München';
const byMode = (url) => ({ 0: 'driving', 2: 'walking', 3: 'transit' })[modeOf(url)] || 'walking';

// ── request building ────────────────────────────────────────────────────────

test('route builds the minimal pb request with no key and no cookie', async () => {
  const r = await run(['route', O, D, '--mode', 'walking']);
  is(r.exitCode, 0, r.stderr);
  is(r.urls.length, 1);
  const u = new URL(r.urls[0]);
  is(u.origin + u.pathname, 'https://www.google.com/maps/preview/directions');
  is(pbOf(r.urls[0]), `!1m2!1s${O}!6e0!1m2!1s${D}!6e0!6m3!20m2!1e2!2e3`);
});

test('each mode maps to its backend code (0 drive, 1 bike, 2 walk, 3 transit)', async () => {
  for (const [m, code] of [
    ['driving', 0],
    ['bicycling', 1],
    ['walking', 2],
    ['transit', 3],
  ]) {
    const r = await run(['route', O, D, '--mode', m]);
    is(modeOf(r.urls[0]), code, m);
  }
});

test('--mode all (default) issues one request per mode', async () => {
  const r = await run(['route', O, D], byMode);
  is(r.exitCode, 0, r.stderr);
  is(r.urls.map(modeOf).sort().join(','), '0,1,2,3');
});

test('--depart encodes local wall-clock time as if UTC, after the mode message', async () => {
  const r = await run(
    ['route', O, D, '--mode', 'transit', '--depart', '2026-10-06T19:00'],
    () => 'transit'
  );
  const t = Date.UTC(2026, 9, 6, 19, 0) / 1000;
  ok(pbOf(r.urls[0]).endsWith(`!6m6!20m2!1e3!2e3!19m2!2e2!3j${t}`), pbOf(r.urls[0]));
});

test('--arrive uses the arrive-by message', async () => {
  const r = await run(
    ['route', O, D, '--mode', 'transit', '--arrive', '2026-10-06T19:00'],
    () => 'transit'
  );
  const t = Date.UTC(2026, 9, 6, 19, 0) / 1000;
  ok(pbOf(r.urls[0]).endsWith(`!6m7!20m2!1e3!2e3!19m3!1e1!2e2!3j${t}`), pbOf(r.urls[0]));
});

test('"!" and "*" in a place are escaped the way Maps escapes them', async () => {
  const r = await run(['route', 'Bar! *1*, München', D, '--mode', 'walking']);
  ok(pbOf(r.urls[0]).startsWith('!1m2!1sBar*21 *2A1*2A, München!6e0'), pbOf(r.urls[0]));
});

// ── decoding and rendering ──────────────────────────────────────────────────

test('walking: duration, distance and via, recommended route starred', async () => {
  const r = await run(['route', O, D, '--mode', 'walking']);
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.includes(`${O}  →  ${D}`), r.stdout);
  ok(/★ 21 min · 1\.5 km {2}via Berg-am-Laim-Straße and Trausnitzstraße/.test(r.stdout), r.stdout);
});

test('transit --json: times from epoch+offset, fare, and per-leg line/stop/headsign', async () => {
  const r = await run(
    ['route', O, D, '--mode', 'transit', '--depart', '2026-10-06T19:00', '--json'],
    () => 'transit'
  );
  is(r.exitCode, 0, r.stderr);
  const [res] = JSON.parse(r.stdout);
  is(res.mode, 'transit');
  is(res.time, 'depart 2026-10-06 19:00');
  const best = res.routes[0];
  is([best.duration, best.departs, best.arrives, best.fare], ['9 min', '19:02', '19:11', '€4.20']);
  is(
    best.legs.map((l) => l.mode),
    ['Walk', 'Bus', 'Walk']
  );
  const bus = best.legs[1];
  is([bus.line, bus.from, bus.departs], ['190', 'Schlüsselbergstraße', '19:03']);
  ok(bus.headsign && bus.stops > 1, JSON.stringify(bus));
});

test('driving shows the typical range', async () => {
  const r = await run(['route', O, D, '--mode', 'driving'], () => 'driving');
  is(r.exitCode, 0, r.stderr);
  ok(/\(typically \d+–\d+ min\)/.test(r.stdout), r.stdout);
});

test('flags before the places do not swallow a place', async () => {
  const r = await run(['route', '--json', O, D, '--mode', 'walking']);
  is(r.exitCode, 0, r.stderr);
  ok(pbOf(r.urls[0]).startsWith(`!1m2!1s${O}!6e0!1m2!1s${D}`), pbOf(r.urls[0]));
});

// ── failures ────────────────────────────────────────────────────────────────

test('unknown place: names the query and exits 1', async () => {
  const r = await run(['route', O, 'Xqzzvv Nowhere 99999', '--mode', 'walking'], () => 'unknown');
  is(r.exitCode, 1);
  ok(r.stdout.includes('can\'t find "Xqzzvv Nowhere 99999"'), r.stdout);
});

test('places that exist but do not connect: "no route", exit 1', async () => {
  const r = await run(['route', 'München', 'New York', '--mode', 'driving'], () => 'noroute');
  is(r.exitCode, 1);
  ok(r.stdout.includes('no driving route'), r.stdout);
});

test('one failing mode does not fail the others', async () => {
  const r = await run(['route', O, D], (u) => (modeOf(u) === 3 ? 'noroute' : byMode(u)));
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.includes('no transit route'), r.stdout);
  ok(r.stdout.includes('21 min'), r.stdout);
});

test('a non-JSON body is reported as an endpoint change, not as zero routes', async () => {
  const r = await run(['route', O, D, '--mode', 'walking'], () => '<html>sorry</html>');
  is(r.exitCode, 1);
  ok(r.stdout.includes('endpoint may have changed'), r.stdout);
});

test('HTTP errors surface the status', async () => {
  const r = await run(['route', O, D, '--mode', 'walking'], () => ({ status: 429, body: '' }));
  is(r.exitCode, 1);
  ok(r.stdout.includes('HTTP 429'), r.stdout);
});

test('routes without durations are reported as a layout change', async () => {
  const body =
    ")]}'\n" +
    JSON.stringify([
      [
        [[[['A', null, [null, null, 1, 2]]]], [[['B', null, [null, null, 3, 4]]]]],
        [[[null, 'x', [1, '1 m', 0], null]]],
      ],
    ]);
  const r = await run(['route', 'A', 'B', '--mode', 'walking'], () => body);
  is(r.exitCode, 1);
  ok(r.stdout.includes('layout changed'), r.stdout);
});

test('valid JSON with a changed envelope is a layout error, not "no route"', async () => {
  for (const body of [
    ")]}'\n[]",
    ')]}\'\n{"error":"x"}',
    ")]}'\n[[null, []]]",
    ')]}\'\n[[[[[["A"]]]], {}]]',
  ]) {
    const r = await run(['route', O, D, '--mode', 'walking'], () => body);
    is(r.exitCode, 1, body);
    ok(r.stdout.includes('unexpected response layout'), `${body} → ${r.stdout}`);
    ok(!r.stdout.includes('no walking route'), body);
  }
});

test('a request that never answers times out instead of hanging', async () => {
  const r = await run(['route', O, D, '--mode', 'walking'], () => HANG, { GMAPS_TIMEOUT_MS: '50' });
  is(r.exitCode, 1, r.stderr);
  ok(r.stdout.includes('no answer within 0.05s'), r.stdout);
});

test('--depart HH:MM resolves to a date and shows it', async () => {
  const r = await run(
    ['route', O, D, '--mode', 'transit', '--depart', '19:00', '--json'],
    () => 'transit'
  );
  is(r.exitCode, 0, r.stderr);
  ok(/^depart \d{4}-\d{2}-\d{2} 19:00$/.test(JSON.parse(r.stdout)[0].time), r.stdout.slice(0, 200));
});

// ── argument errors (exit 2, no request) ────────────────────────────────────

test('usage errors exit 2 without any request', async () => {
  for (const argv of [
    ['route', O],
    ['route', O, D, 'extra'],
    ['route', O, D, '--mode', 'boat'],
    ['route', O, D, '--mode'],
    ['route', O, D, '--depart', '25:00'],
    ['route', O, D, '--depart', '2026-13-01T10:00'],
    ['route', O, D, '--depart', '2026-02-31T10:00'],
    ['route', O, D, '--arrive', '2026-04-31T10:00'],
    ['route', O, D, '--depart', '19:00', '--arrive', '20:00'],
    ['route', O, D, '--bogus'],
    ['frobnicate', O, D],
  ]) {
    const r = await run(argv);
    is(r.exitCode, 2, argv.join(' ') + ' → ' + r.stderr);
    is(r.urls.length, 0, argv.join(' '));
  }
});

test('link prints a Maps URL and makes no request', async () => {
  const r = await run(['link', O, D, '--mode', 'transit']);
  is(r.exitCode, 0, r.stderr);
  is(r.urls.length, 0);
  const u = new URL(r.stdout.trim());
  is(
    [
      u.searchParams.get('origin'),
      u.searchParams.get('destination'),
      u.searchParams.get('travelmode'),
    ],
    [O, D, 'transit']
  );
});

test('link --json lists every mode with its URL', async () => {
  const r = await run(['link', O, D, '--json']);
  is(r.exitCode, 0, r.stderr);
  is(r.urls, []);
  const links = JSON.parse(r.stdout);
  is(
    links.map((l) => [l.mode, new URL(l.url).searchParams.get('travelmode')]),
    ['walking', 'transit', 'bicycling', 'driving'].map((m) => [m, m])
  );
});

test('an unknown place exits 1 in --json mode too, with the error in the JSON', async () => {
  const r = await run(
    ['route', O, 'Xqzzvv Nowhere 99999', '--mode', 'walking', '--json'],
    () => 'unknown'
  );
  is(r.exitCode, 1);
  is(JSON.parse(r.stdout)[0].routes, []);
  ok(JSON.parse(r.stdout)[0].error.includes('can\'t find "Xqzzvv Nowhere 99999"'), r.stdout);
});

test('--help exits 0 and lists the options', async () => {
  const r = await run(['--help']);
  is(r.exitCode, 0);
  ok(/--depart/.test(r.stdout) && /--arrive/.test(r.stdout) && /--mode/.test(r.stdout), r.stdout);
});
