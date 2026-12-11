import test, { is, ok } from 'tst';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const panel = require('../scripts/lib/panel.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'review-'));
const TAB = 'ABCDEF0123456789';

// ── review send ─────────────────────────────────────────────────────────────
test('send appends numbered lines to inbox.jsonl, one per message', () => {
  const dir = tmp();
  is(panel.send(fs, dir, '{"action":"load-items","items":[]}', 1), { seq: 1 });
  is(panel.send(fs, dir, '{"action":"update-status","id":"a","status":"approved"}', 2), { seq: 2 });
  const lines = fs.readFileSync(path.join(dir, 'inbox.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  is(lines, [
    { seq: 1, ts: 1, msg: { action: 'load-items', items: [] } },
    { seq: 2, ts: 2, msg: { action: 'update-status', id: 'a', status: 'approved' } },
  ]);
});

test('send refuses non-JSON, unknown actions, a missing panel and oversized messages', () => {
  const dir = tmp();
  const refused = (fn) => { try { fn(); } catch (e) { return e instanceof panel.Refused ? e.message : 'other:' + e.message; } return ''; };
  ok(refused(() => panel.send(fs, dir, 'nope')).includes('not JSON'));
  ok(refused(() => panel.send(fs, dir, '[1]')).includes('JSON object'));
  ok(refused(() => panel.send(fs, dir, '{"action":"rm -rf"}')).includes('unknown action'));
  ok(refused(() => panel.send(fs, path.join(dir, 'absent'), '{"action":"clear-pins"}')).includes('review install'));
  ok(refused(() => panel.send(fs, dir, JSON.stringify({ action: 'load-items', pad: 'x'.repeat(60000) }))).includes('limit'));
  is(fs.existsSync(path.join(dir, 'inbox.jsonl')), false);
});

test('every action the panel handles is accepted by send, and the template handles no other', () => {
  const tpl = fs.readFileSync(path.join(root, 'templates/review.shtml'), 'utf8');
  const handled = [...tpl.matchAll(/msg\.action === '([a-z-]+)'/g)].map((m) => m[1]);
  is([...new Set(handled)].sort(), [...panel.ACTIONS].sort());
});

test('sequence numbers continue after a compaction', () => {
  const dir = tmp();
  const big = 'x'.repeat(40000);
  for (let i = 0; i < 8; i++) panel.send(fs, dir, JSON.stringify({ action: 'add-comment', id: 'a', text: big }));
  const seqs = panel.readInbox(fs, dir).map((e) => e.seq);
  is(seqs[seqs.length - 1], 8);
  is(panel.send(fs, dir, '{"action":"clear-pins"}').seq, 9);
});

// ── review install ──────────────────────────────────────────────────────────
test('install lays out the panel, resolves the webhook, is idempotent and keeps panel data', () => {
  const dir = path.join(tmp(), 'sprinkles', 'review');
  const r1 = panel.install({ fs, pkgRoot: root, dir, webhook: 'https://hooks.example/review' });
  ok(r1.changed.length > 10);
  for (const f of ['review.shtml', 'enter.resolved.js', 'overlay/enter.js', 'overlay/snap-builder.js', 'cgi-bin/inbox', 'cgi-bin/tab', 'cgi-bin/overlay']) {
    ok(fs.existsSync(path.join(dir, f)), f);
  }
  const resolved = fs.readFileSync(path.join(dir, 'enter.resolved.js'), 'utf8');
  ok(resolved.includes("WEBHOOK_URL = 'https://hooks.example/review'"));
  ok(!resolved.includes('__WEBHOOK_URL__') && !resolved.includes('__SPECK_WEBHOOK_URL__'));
  // cgi-bin and its scripts: owner-writable only, scripts executable
  is(fs.statSync(path.join(dir, 'cgi-bin')).mode & 0o777, 0o755);
  is(fs.statSync(path.join(dir, 'cgi-bin/tab')).mode & 0o777, 0o755);
  is(fs.statSync(path.join(dir, 'review.shtml')).mode & 0o022, 0);
  ok(fs.readFileSync(path.join(dir, 'cgi-bin/tab'), 'utf8').startsWith('#!/bin/sh\n'));
  // panel data survives, nothing is rewritten, the webhook is remembered
  panel.send(fs, dir, '{"action":"clear-pins"}');
  fs.writeFileSync(path.join(dir, 'tabs.json'), '{}\n');
  const r2 = panel.install({ fs, pkgRoot: root, dir });
  is(r2.changed, []);
  is(r2.webhookUrl, 'https://hooks.example/review');
  is(panel.readInbox(fs, dir).length, 1);
  is(fs.readFileSync(path.join(dir, 'tabs.json'), 'utf8'), '{}\n');
});

test('install refuses a webhook that is not a plain http(s) URL', () => {
  for (const bad of ["javascript:alert(1)", "https://x/'+alert(1)+'", 'not a url']) {
    let err = '';
    try { panel.install({ fs, pkgRoot: root, dir: path.join(tmp(), 'r'), webhook: bad }); } catch (e) { err = e.message; }
    ok(err.includes('--webhook-url'), bad);
  }
});

test('the shipped overlay placeholders are the two install resolves', () => {
  const src = fs.readFileSync(path.join(root, 'overlay/enter.js'), 'utf8');
  is([...new Set(src.match(/__[A-Z_]*WEBHOOK_URL__/g))].sort(), ['__SPECK_WEBHOOK_URL__', '__WEBHOOK_URL__']);
});

// ── cgi jobs ────────────────────────────────────────────────────────────────
function setup(extra = {}) {
  const dir = path.join(tmp(), 'review');
  panel.install({ fs, pkgRoot: root, dir, webhook: 'https://hooks.example/r' });
  const spawned = [];
  const evals = [];
  const ctx = {
    fs, dir, now: () => 1000, log: () => {},
    exec: { spawn: async (argv) => { spawned.push(argv); return extra.spawn ? extra.spawn(argv) : { exitCode: 0, stdout: `opened [targetId: ${TAB}]`, stderr: '' }; } },
    browser: () => ({ evalAsync: async (tab, src) => { evals.push({ tab, src }); return extra.evalResult ?? { ok: true }; } }),
  };
  const call = async (name, method, body, query = '') => {
    const out = await panel.cgi(name, { ...ctx, env: { REQUEST_METHOD: method, QUERY_STRING: query }, stdin: body === undefined ? '' : JSON.stringify(body) });
    const text = out.toString('utf8');
    const at = text.indexOf('\r\n\r\n');
    const head = text.slice(0, at);
    return { status: Number(/Status: (\d+)/.exec(head)[1]), body: out.subarray(at + 4), text: text.slice(at + 4) };
  };
  return { dir, spawned, evals, call };
}

test('tab job: opens a foreground tab for an http(s) URL only, and registers it', async () => {
  const t = setup();
  const r = await t.call('tab', 'POST', { op: 'open', url: 'https://main--s--o.aem.page/x' });
  is(r.status, 200);
  is(JSON.parse(r.text), { tab: TAB });
  is(t.spawned, [['playwright-cli', 'open', 'https://main--s--o.aem.page/x', '--foreground']]);
  ok(JSON.parse(fs.readFileSync(path.join(t.dir, 'tabs.json'), 'utf8'))[TAB]);
  for (const url of ['file:///etc/passwd', 'javascript:1', 'chrome://settings', '--help', 'https://x/' + 'a'.repeat(3000)]) {
    is((await t.call('tab', 'POST', { op: 'open', url })).status, 400, url.slice(0, 30));
  }
  is(t.spawned.length, 1);
});

test('tab job: closes only a tab the panel opened', async () => {
  const t = setup();
  is((await t.call('tab', 'POST', { op: 'close', tab: 'ZZZZZZZZZZZZ' })).status, 403);
  is((await t.call('tab', 'POST', { op: 'close', tab: '../x' })).status, 400);
  await t.call('tab', 'POST', { op: 'open', url: 'https://example.com/' });
  is((await t.call('tab', 'POST', { op: 'close', tab: TAB })).status, 200);
  is(t.spawned[t.spawned.length - 1], ['playwright-cli', 'tab-close', '--tab', TAB]);
  is(JSON.parse(fs.readFileSync(path.join(t.dir, 'tabs.json'), 'utf8'))[TAB], undefined);
});

test('overlay job: evaluates only the overlay files, with data (never code) from the frame', async () => {
  const t = setup();
  await t.call('tab', 'POST', { op: 'open', url: 'https://example.com/' });
  const pins = [{ num: 1, comment: "x';alert(1);//", url: 'https://example.com/' }];
  is((await t.call('overlay', 'POST', { tab: TAB, op: 'inject', pins, wantAdd: true })).status, 200);
  const src = t.evals[0].src;
  is(t.evals[0].tab, { targetId: TAB });
  ok(src.startsWith('(function(){window.__sliccWantAdd=true;window.__sliccReviewAll=' + JSON.stringify(pins) + ';})();\n'));
  ok(src.endsWith(fs.readFileSync(path.join(t.dir, 'enter.resolved.js'), 'utf8')));
  await t.call('overlay', 'POST', { tab: TAB, op: 'exit' });
  is(t.evals[1].src, fs.readFileSync(path.join(t.dir, 'overlay/exit.js'), 'utf8'));
  await t.call('overlay', 'POST', { tab: TAB, op: 'marker', num: 3, done: true });
  ok(t.evals[2].src.startsWith('window.__rvRemoveNum=3;window.__rvRemoveDone=true;\n'));
});

test('overlay job refuses: unknown tab, code in the payload, bad pins and numbers, unknown op', async () => {
  const t = setup();
  const run = (b) => t.call('overlay', 'POST', b);
  is((await run({ tab: TAB, op: 'exit' })).status, 403, 'a tab the panel did not open');
  await t.call('tab', 'POST', { op: 'open', url: 'https://example.com/' });
  is((await run({ tab: TAB, op: 'eval', source: 'alert(1)' })).status, 400);
  is((await run({ tab: TAB, op: 'inject', pins: 'x' })).status, 400);
  is((await run({ tab: TAB, op: 'inject', pins: [1] })).status, 400);
  is((await run({ tab: TAB, op: 'inject', pins: new Array(501).fill({}) })).status, 400);
  is((await run({ tab: TAB, op: 'marker', num: '1;alert(1)', done: true })).status, 400);
  is((await run({ tab: TAB, op: 'marker', num: 1, done: 'true' })).status, 400);
  is((await t.call('overlay', 'GET')).status, 405);
  is(t.evals.length, 0, 'nothing was evaluated');
});

test('snapshot job opens a tab, runs the builder file, and always closes the tab', async () => {
  const t = setup({ evalResult: '{"html":"<p>x</p>"}' });
  const r = await t.call('snapshot', 'POST', { url: 'https://example.com/p' });
  is(JSON.parse(r.text), { result: '{"html":"<p>x</p>"}' });
  is(t.evals[0].src, fs.readFileSync(path.join(t.dir, 'overlay/snap-builder.js'), 'utf8'));
  is(t.spawned[t.spawned.length - 1], ['playwright-cli', 'tab-close', '--tab', TAB]);
  is((await t.call('snapshot', 'POST', { url: 'ftp://x/' })).status, 400);
});

test('render job runs fixed argv: fountain on a /home path, curl on an http(s) URL', async () => {
  const t = setup({ spawn: async () => ({ exitCode: 0, stdout: 'OUT', stderr: '' }) });
  is(JSON.parse((await t.call('render', 'POST', { op: 'fountain', path: '/shared/a b.fountain' })).text).stdout, 'OUT');
  is(t.spawned[0], ['fountain', 'render', '/home/a b.fountain', '--json']);
  await t.call('render', 'POST', { op: 'fetch', url: 'https://example.com/a?b=c d' });
  is(t.spawned[1], ['curl', '-fL', '--max-time', '20', 'https://example.com/a?b=c%20d']);
  for (const body of [
    { op: 'fountain', path: '/etc/passwd' }, { op: 'fountain', path: '/home/../etc/x' },
    { op: 'fountain', path: 'relative' }, { op: 'fountain', path: '-x' },
    { op: 'fetch', url: 'file:///etc/passwd' }, { op: 'sh', cmd: 'id' }, {},
  ]) {
    ok([400, 403].includes((await t.call('render', 'POST', body)).status), JSON.stringify(body));
  }
  is(t.spawned.length, 2, 'refused requests ran nothing');
});

test('file job serves images and fonts under /home, nothing else', async () => {
  const t = setup();
  const home = tmp();
  const real = panel.homePath('/shared/x.png');
  is(real, '/home/x.png');
  // the job reads the mapped path; serve it from a stub fs
  const png = Buffer.from([137, 80, 78, 71]);
  const ctx = { fs: { readFileSync: (p) => { if (p !== '/home/pics/x.png') throw new Error('ENOENT ' + p); return png; } }, dir: home };
  const out = await panel.cgi('file', { ...ctx, env: { REQUEST_METHOD: 'GET', QUERY_STRING: 'path=' + encodeURIComponent('/shared/pics/x.png') } });
  const text = out.toString('latin1');
  ok(text.includes('Status: 200') && text.includes('Content-Type: image/png'));
  ok(out.subarray(out.length - 4).equals(png));
  for (const p of ['/etc/hosts', '/home/pics/secret.txt', '/home/../etc/x.png', '/home/pics/.env', 'x.png']) {
    const r = await t.call('file', 'GET', undefined, 'path=' + encodeURIComponent(p));
    ok([400, 403].includes(r.status), p);
  }
});

test('an unknown job, a bad body and an exception answer JSON errors, not a crash', async () => {
  const t = setup();
  is((await t.call('shell', 'POST', {})).status, 404);
  const bad = await panel.cgi('tab', { fs, dir: t.dir, env: { REQUEST_METHOD: 'POST' }, stdin: 'not json' });
  ok(bad.toString().includes('Status: 400'));
  const boom = setup({ spawn: async () => { throw new Error('boom'); } });
  is((await boom.call('tab', 'POST', { op: 'open', url: 'https://example.com/' })).status, 500);
});

// ── the shipped panel ───────────────────────────────────────────────────────
test('the template uses only the SLICC 7 frame bridge', () => {
  const tpl = fs.readFileSync(path.join(root, 'templates/review.shtml'), 'utf8');
  for (const gone of ['slicc.on(', 'slicc.exec', 'slicc.browser', 'readFileBinary', '/workspace/', '/shared/']) {
    ok(!tpl.includes(gone), `template still has ${gone}`);
  }
  const used = new Set([...tpl.matchAll(/\bslicc\.([A-Za-z]+)/g)].map((m) => m[1]));
  for (const name of used) ok(['lick', 'getState', 'setState', 'readFile', 'name'].includes(name), `slicc.${name}`);
  // every cgi-bin target the panel fetches is a job install ships
  const targets = new Set([
    ...[...tpl.matchAll(/cgi-bin\/([a-z]+)/g)].map((m) => m[1]),
    ...[...tpl.matchAll(/\bjob\('([a-z]+)'/g)].map((m) => m[1]),
  ]);
  for (const t of targets) ok(panel.JOBS.includes(t) || t === 'inbox', `cgi-bin/${t}`);
  ok(targets.size >= 6);
  for (const j of [...panel.JOBS, 'inbox']) ok(targets.has(j), `panel never calls ${j}`);
});

test('every job wrapper hands the job name to review cgi, and nothing else', () => {
  const dir = path.join(tmp(), 'r');
  panel.install({ fs, pkgRoot: root, dir });
  for (const j of panel.JOBS) {
    const body = fs.readFileSync(path.join(dir, 'cgi-bin', j), 'utf8');
    ok(body.trimEnd().split('\n').pop() === `exec review cgi ${j}`, j);
    ok(!/\$[A-Za-z{(]/.test(body), `${j} interpolates nothing`);
  }
});

test('the template script parses, and its poller applies the inbox by seq', () => {
  const tpl = fs.readFileSync(path.join(root, 'templates/review.shtml'), 'utf8');
  const scripts = [...tpl.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  ok(scripts.length > 0);
  for (const src of scripts) new Function(src); // throws on a syntax error
  const start = tpl.indexOf('async function pollInbox()');
  const body = tpl.slice(start, tpl.indexOf('setInterval(pollInbox', start));
  const applied = [];
  const state = { inboxSeq: 2 };
  const text = [1, 2, 3, 4].map((seq) => JSON.stringify({ seq, ts: 0, msg: { action: 'clear-pins', n: seq } })).join('\n') + '\n{torn';
  const run = new Function(
    'state', 'fetch', 'applyUpdate', 'saveState', 'console', '_stateReady',
    `let inboxBusy=false;\n${body}\nreturn pollInbox;`
  )(state, async () => ({ ok: true, text: async () => text }), async (m) => { applied.push(m.n); }, () => {}, console, true);
  return run().then(() => {
    is(applied, [3, 4]);
    is(state.inboxSeq, 4);
    return run().then(() => is(applied, [3, 4], 'a second poll replays nothing'));
  });
});
