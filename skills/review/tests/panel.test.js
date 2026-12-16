import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { is, ok } from 'tst';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const panel = require('../scripts/lib/panel.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'review-'));
const TAB = 'ABCDEF0123456789';
const REVIEW = '/opt/user/node_modules/@ai-ecoverse/review/scripts/review';

test('send appends numbered lines to inbox.jsonl, one per message', () => {
  const dir = tmp();
  is(panel.send(fs, dir, '{"action":"load-items","items":[]}', 1), { seq: 1 });
  is(panel.send(fs, dir, '{"action":"update-status","id":"a","status":"approved"}', 2), { seq: 2 });
  const lines = fs
    .readFileSync(path.join(dir, 'inbox.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  is(lines, [
    { seq: 1, ts: 1, msg: { action: 'load-items', items: [] } },
    { seq: 2, ts: 2, msg: { action: 'update-status', id: 'a', status: 'approved' } },
  ]);
});

test('send refuses non-JSON, unknown actions, a missing panel and oversized messages', () => {
  const dir = tmp();
  const refused = (fn) => {
    try {
      fn();
    } catch (e) {
      return e instanceof panel.Refused ? e.message : 'other:' + e.message;
    }
    return '';
  };
  ok(refused(() => panel.send(fs, dir, 'nope')).includes('not JSON'));
  ok(refused(() => panel.send(fs, dir, '[1]')).includes('JSON object'));
  ok(refused(() => panel.send(fs, dir, '{"action":"rm -rf"}')).includes('unknown action'));
  ok(
    refused(() => panel.send(fs, path.join(dir, 'absent'), '{"action":"clear-pins"}')).includes(
      'review install'
    )
  );
  ok(
    refused(() =>
      panel.send(fs, dir, JSON.stringify({ action: 'load-items', pad: 'x'.repeat(60000) }))
    ).includes('limit')
  );
  is(fs.existsSync(path.join(dir, 'inbox.jsonl')), false);
});

test('every action the panel handles is accepted by send, and the template handles no other', () => {
  const tpl = fs.readFileSync(path.join(root, 'templates/review.shtml'), 'utf8');
  const handled = [...tpl.matchAll(/msg\.action === '([a-z-]+)'/g)].map((m) => m[1]);
  is([...new Set(handled)].sort(), [...panel.ACTIONS].sort());
});

test('compaction never drops a message the panel has not acknowledged', async () => {
  const dir = tmp();
  const pad = 'x'.repeat(2000);
  for (let i = 0; i < 250; i++) {
    panel.send(fs, dir, JSON.stringify({ action: 'ensure-item', id: 'card-' + i, title: pad }));
    panel.send(
      fs,
      dir,
      JSON.stringify({ action: 'add-findings', id: 'card-' + i, source: 's', summary: pad })
    );
  }
  const all = panel.readInbox(fs, dir);
  is(all.length, 500);
  is(
    all.map((e) => e.seq),
    Array.from({ length: 500 }, (_, i) => i + 1)
  );
  is(new Set(all.filter((e) => e.msg.action === 'ensure-item').map((e) => e.msg.id)).size, 250);
});

test('after an ack, compaction drops only acknowledged lines and keeps the numbering', async () => {
  const dir = tmp();
  const pad = 'x'.repeat(40000);
  for (let i = 0; i < 8; i++)
    panel.send(fs, dir, JSON.stringify({ action: 'add-comment', id: 'a', text: pad }));
  is(panel.readInbox(fs, dir).length, 8);
  const ack = await panel.cgi('ack', {
    fs,
    dir,
    env: { REQUEST_METHOD: 'POST', CONTENT_TYPE: 'application/json' },
    stdin: '{"seq":5}',
  });
  ok(ack.toString().includes('Status: 200'));
  panel.send(fs, dir, JSON.stringify({ action: 'add-comment', id: 'a', text: pad }));
  is(
    panel.readInbox(fs, dir).map((e) => e.seq),
    [6, 7, 8, 9]
  );
  is(panel.send(fs, dir, '{"action":"clear-pins"}').seq, 10);
});

test('an ack never moves backwards, and is refused when it is not a number', async () => {
  const dir = tmp();
  const ack = (body) =>
    panel.cgi('ack', {
      fs,
      dir,
      env: { REQUEST_METHOD: 'POST', CONTENT_TYPE: 'application/json' },
      stdin: JSON.stringify(body),
    });
  await ack({ seq: 7 });
  await ack({ seq: 3 });
  is(fs.readFileSync(path.join(dir, 'inbox.ack'), 'utf8').trim(), '7');
  ok((await ack({ seq: '9' })).toString().includes('Status: 400'));
});

test('install lays out the panel, resolves the webhook, is idempotent and keeps panel data', () => {
  const dir = path.join(tmp(), 'sprinkles', 'review');
  const r1 = panel.install({
    fs,
    pkgRoot: root,
    dir,
    webhook: 'https://hooks.example/review',
    reviewPath: REVIEW,
  });
  ok(r1.changed.length > 10);
  for (const f of [
    'review.shtml',
    'enter.resolved.js',
    'overlay/enter.js',
    'overlay/snap-builder.js',
    'cgi-bin/inbox',
    'cgi-bin/tab',
    'cgi-bin/overlay',
  ]) {
    ok(fs.existsSync(path.join(dir, f)), f);
  }
  const resolved = fs.readFileSync(path.join(dir, 'enter.resolved.js'), 'utf8');
  ok(resolved.includes("WEBHOOK_URL = 'https://hooks.example/review'"));
  ok(!resolved.includes('__WEBHOOK_URL__') && !resolved.includes('__SPECK_WEBHOOK_URL__'));
  is(fs.statSync(path.join(dir, 'cgi-bin')).mode & 0o777, 0o755);
  is(fs.statSync(path.join(dir, 'cgi-bin/tab')).mode & 0o777, 0o755);
  is(fs.statSync(path.join(dir, 'review.shtml')).mode & 0o022, 0);
  is(
    fs.readFileSync(path.join(dir, 'cgi-bin/tab'), 'utf8'),
    `#!/bin/sh\nexec '${REVIEW}' cgi tab\n`
  );
  panel.send(fs, dir, '{"action":"clear-pins"}');
  fs.writeFileSync(path.join(dir, 'tabs.json'), '{}\n');
  const r2 = panel.install({ fs, pkgRoot: root, dir, reviewPath: REVIEW });
  is(r2.changed, []);
  is(r2.webhookUrl, 'https://hooks.example/review');
  is(panel.readInbox(fs, dir).length, 1);
  is(fs.readFileSync(path.join(dir, 'tabs.json'), 'utf8'), '{}\n');
});

test('install refuses a review path that is relative or holds a quote', () => {
  for (const bad of ['review', "/opt/it's/review", '', undefined]) {
    let err = '';
    try {
      panel.install({ fs, pkgRoot: root, dir: path.join(tmp(), 'r'), reviewPath: bad });
    } catch (e) {
      err = e.message;
    }
    ok(err.includes('absolute path'), String(bad));
  }
});

test('install refuses a webhook that is not a plain http(s) URL', () => {
  for (const bad of ['javascript:alert(1)', "https://x/'+alert(1)+'", 'not a url']) {
    let err = '';
    try {
      panel.install({
        fs,
        pkgRoot: root,
        dir: path.join(tmp(), 'r'),
        webhook: bad,
        reviewPath: REVIEW,
      });
    } catch (e) {
      err = e.message;
    }
    ok(err.includes('--webhook-url'), bad);
  }
});

test('the shipped overlay placeholders are the two install resolves', () => {
  const src = fs.readFileSync(path.join(root, 'overlay/enter.js'), 'utf8');
  is([...new Set(src.match(/__[A-Z_]*WEBHOOK_URL__/g))].sort(), [
    '__SPECK_WEBHOOK_URL__',
    '__WEBHOOK_URL__',
  ]);
});

function setup(extra = {}) {
  const dir = path.join(tmp(), 'review');
  panel.install({ fs, pkgRoot: root, dir, webhook: 'https://hooks.example/r', reviewPath: REVIEW });
  const spawned = [];
  const evals = [];
  const ctx = {
    fs,
    dir,
    now: () => 1000,
    log: () => {},
    exec: {
      spawn: async (argv) => {
        spawned.push(argv);
        return extra.spawn
          ? extra.spawn(argv)
          : { exitCode: 0, stdout: `opened [targetId: ${TAB}]`, stderr: '' };
      },
    },
    browser: () => ({
      evalAsync: async (tab, src) => {
        evals.push({ tab, src });
        return extra.evalResult ?? { ok: true };
      },
    }),
  };
  const call = async (name, method, body, query = '', env = {}) => {
    const out = await panel.cgi(name, {
      ...ctx,
      env: {
        REQUEST_METHOD: method,
        QUERY_STRING: query,
        CONTENT_TYPE: 'application/json',
        ...env,
      },
      stdin: body === undefined ? '' : JSON.stringify(body),
    });
    const text = out.toString('utf8');
    const at = text.indexOf('\r\n\r\n');
    const head = text.slice(0, at);
    return {
      status: Number(/Status: (\d+)/.exec(head)[1]),
      body: out.subarray(at + 4),
      text: text.slice(at + 4),
    };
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
  for (const url of [
    'file:///etc/passwd',
    'javascript:1',
    'chrome://settings',
    '--help',
    'https://x/' + 'a'.repeat(3000),
  ]) {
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
  is(
    (await t.call('overlay', 'POST', { tab: TAB, op: 'inject', pins, wantAdd: true })).status,
    200
  );
  const src = t.evals[0].src;
  is(t.evals[0].tab, { targetId: TAB });
  ok(
    src.startsWith(
      '(function(){window.__sliccWantAdd=true;window.__sliccReviewAll=' +
        JSON.stringify(pins) +
        ';})();\n'
    )
  );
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
  is(
    JSON.parse(
      (await t.call('render', 'POST', { op: 'fountain', path: '/home/a b.fountain' })).text
    ).stdout,
    'OUT'
  );
  is(t.spawned[0], ['fountain', 'render', '/home/a b.fountain', '--json']);
  await t.call('render', 'POST', { op: 'fetch', url: 'https://example.com/a?b=c d' });
  is(t.spawned[1], ['curl', '-fL', '--max-time', '20', 'https://example.com/a?b=c%20d']);
  for (const body of [
    { op: 'fountain', path: '/etc/passwd' },
    { op: 'fountain', path: '/shared/a.fountain' },
    { op: 'fountain', path: '/home/../etc/x' },
    { op: 'fountain', path: 'relative' },
    { op: 'fountain', path: '-x' },
    { op: 'fetch', url: 'file:///etc/passwd' },
    { op: 'sh', cmd: 'id' },
    {},
  ]) {
    ok([400, 403].includes((await t.call('render', 'POST', body)).status), JSON.stringify(body));
  }
  is(t.spawned.length, 2, 'refused requests ran nothing');
});

test('annotations job serves the installed mcpcat editor, and says how to install it when missing', async () => {
  const t = setup();
  ok(fs.existsSync(path.join(t.dir, 'cgi-bin/annotations')), 'install writes the job');
  const r = await t.call('annotations', 'GET');
  is(r.status, 200);
  is(r.text, fs.readFileSync(path.join(root, 'overlay/annotations.js'), 'utf8'));
  ok(
    /^\/\/ GENERATED[^\n]*@ai-ecoverse\/mcpcat@\d+\.\d+\.\d+[^\n]*\nfunction annotationEditor\(channel, send\) \{/.test(
      r.text
    )
  );
  ok(!/<\/script/i.test(r.text), 'the editor embeds in a srcdoc script');
  is((await t.call('annotations', 'POST', {})).status, 405);
  fs.rmSync(path.join(t.dir, 'overlay/annotations.js'));
  const gone = await t.call('annotations', 'GET');
  is(gone.status, 404);
  ok(JSON.parse(gone.text).error.includes('review install'));
});

test('file job serves images and fonts under /home, nothing else', async () => {
  const t = setup();
  const home = tmp();
  let shared = '';
  try {
    panel.homePath('/shared/x.png');
  } catch (e) {
    shared = e.message;
  }
  ok(shared.includes('/shared does not exist on SLICC 7'));
  const png = Buffer.from([137, 80, 78, 71]);
  const ctx = {
    fs: {
      readFileSync: (p) => {
        if (p !== '/home/pics/x.png') throw new Error('ENOENT ' + p);
        return png;
      },
    },
    dir: home,
  };
  const out = await panel.cgi('file', {
    ...ctx,
    env: { REQUEST_METHOD: 'GET', QUERY_STRING: 'path=' + encodeURIComponent('/home/pics/x.png') },
  });
  const text = out.toString('latin1');
  ok(text.includes('Status: 200') && text.includes('Content-Type: image/png'));
  ok(out.subarray(out.length - 4).equals(png));
  for (const p of [
    '/etc/hosts',
    '/home/pics/secret.txt',
    '/home/../etc/x.png',
    '/home/pics/.env',
    'x.png',
  ]) {
    const r = await t.call('file', 'GET', undefined, 'path=' + encodeURIComponent(p));
    ok([400, 403].includes(r.status), p);
  }
});

test('an unknown job, a bad body and an exception answer JSON errors, not a crash', async () => {
  const t = setup();
  is((await t.call('shell', 'POST', {})).status, 404);
  const bad = await panel.cgi('tab', {
    fs,
    dir: t.dir,
    env: { REQUEST_METHOD: 'POST', CONTENT_TYPE: 'application/json' },
    stdin: 'not json',
  });
  ok(bad.toString().includes('Status: 400'));
  const boom = setup({
    spawn: async () => {
      throw new Error('boom');
    },
  });
  is((await boom.call('tab', 'POST', { op: 'open', url: 'https://example.com/' })).status, 500);
});

test('the template uses only the SLICC 7 frame bridge', () => {
  const tpl = fs.readFileSync(path.join(root, 'templates/review.shtml'), 'utf8');
  for (const gone of [
    'slicc.on(',
    'slicc.exec',
    'slicc.browser',
    'readFileBinary',
    '/workspace/',
    '/shared/',
  ]) {
    ok(!tpl.includes(gone), `template still has ${gone}`);
  }
  const used = new Set([...tpl.matchAll(/\bslicc\.([A-Za-z]+)/g)].map((m) => m[1]));
  for (const name of used)
    ok(
      ['lick', 'getState', 'setState', 'readFile', 'name', 'frame'].includes(name),
      `slicc.${name}`
    );
  const targets = new Set([
    ...[...tpl.matchAll(/cgi-bin\/([a-z]+)/g)].map((m) => m[1]),
    ...[...tpl.matchAll(/\bjob\('([a-z]+)'/g)].map((m) => m[1]),
  ]);
  for (const t of targets) ok(panel.JOBS.includes(t) || t === 'inbox', `cgi-bin/${t}`);
  ok(targets.size >= 6);
  for (const j of [...panel.JOBS, 'inbox']) ok(targets.has(j), `panel never calls ${j}`);
});

test('every job wrapper execs the absolute review path with its job name, and nothing else', () => {
  const dir = path.join(tmp(), 'r');
  panel.install({ fs, pkgRoot: root, dir, reviewPath: REVIEW });
  for (const j of panel.JOBS) {
    is(
      fs.readFileSync(path.join(dir, 'cgi-bin', j), 'utf8'),
      `#!/bin/sh\nexec '${REVIEW}' cgi ${j}\n`
    );
  }
});

test('the inbox script refuses a cross-site request and otherwise prints the log', () => {
  const dir = path.join(tmp(), 'r');
  panel.install({ fs, pkgRoot: root, dir, reviewPath: REVIEW });
  panel.send(fs, dir, '{"action":"clear-pins"}');
  const script = path.join(dir, 'cgi-bin/inbox');
  const run = (env) =>
    spawnSync('sh', [script], {
      cwd: dir,
      env: { PATH: process.env.PATH, ...env },
      encoding: 'utf8',
    });
  const bad = run({ HTTP_SEC_FETCH_SITE: 'cross-site' });
  ok(bad.stdout.includes('403') && !bad.stdout.includes('clear-pins'));
  ok(run({ HTTP_SEC_FETCH_SITE: 'same-origin' }).stdout.includes('clear-pins'));
});

test('cgi refuses cross-site and cross-origin requests and non-JSON POSTs, and changes nothing', async () => {
  const t = setup();
  const open = { op: 'open', url: 'https://example.com/' };
  is((await t.call('tab', 'POST', open, '', { HTTP_SEC_FETCH_SITE: 'cross-site' })).status, 403);
  is(
    (
      await t.call('tab', 'POST', open, '', {
        HTTP_ORIGIN: 'https://evil.example',
        HTTP_HOST: 'localhost:8787',
      })
    ).status,
    403
  );
  is(
    (await t.call('tab', 'POST', open, '', { HTTP_ORIGIN: 'null', HTTP_HOST: 'localhost:8787' }))
      .status,
    403
  );
  is((await t.call('tab', 'POST', open, '', { CONTENT_TYPE: 'text/plain' })).status, 415);
  is(
    (await t.call('tab', 'POST', open, '', { CONTENT_TYPE: 'application/x-www-form-urlencoded' }))
      .status,
    415
  );
  is(
    (
      await t.call('file', 'GET', undefined, 'path=/home/a.png', {
        HTTP_SEC_FETCH_SITE: 'cross-site',
      })
    ).status,
    403
  );
  is(t.spawned.length, 0);
  is(
    (
      await t.call('tab', 'POST', open, '', {
        HTTP_SEC_FETCH_SITE: 'same-origin',
        HTTP_ORIGIN: 'http://h:1',
        HTTP_HOST: 'h:1',
        CONTENT_TYPE: 'application/json; charset=utf-8',
      })
    ).status,
    200
  );
});

test('hydration uses saved state at once, and gives a host a moment to send its own init first', async () => {
  const tpl = fs.readFileSync(path.join(root, 'templates/review.shtml'), 'utf8');
  const start = tpl.indexOf('Promise.resolve().then(() => slicc.getState())');
  const block = tpl.slice(start, tpl.indexOf('}, () => {});', start) + '}, () => {});'.length);
  const run = async (saved) => {
    const inits = [];
    const timers = [];
    new Function('slicc', 'doInit', 'setTimeout', block)(
      { getState: async () => saved },
      (s) => inits.push(s),
      (fn) => timers.push(fn)
    );
    await new Promise((r) => setImmediate(r));
    return { inits, timers };
  };
  const full = await run({ items: [1] });
  is(full.inits, [{ items: [1] }]);
  is(full.timers.length, 0);
  const fresh = await run(undefined);
  is(fresh.inits, []);
  is(fresh.timers.length, 1);
  const handler = tpl.slice(
    tpl.indexOf("window.addEventListener('message', function onSprinkleInit")
  );
  ok(handler.includes('Promise.resolve(slicc.getState()).then((saved) => doInit(saved)'));
});
