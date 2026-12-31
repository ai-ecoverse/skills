// `bluebubbles attachment <guid>`: binary-safe download, redaction, usage and
// path safety. fetch() is replaced per test; no network is touched.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { is, ok, rejects } from 'tst';
import * as _mod_0 from './harness.js';

const { load } = _mod_0.default || _mod_0;

const SECRET = 'sup3r-s3cret-pw';
const SECRET_ENC = encodeURIComponent('p@ss w/rd+é');
const GUID = 'at_0_11111111-2222-3333-4444-555555555555';
const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80, 0x0a, 0x0d,
]);

function fakeResponse({ status = 200, body = PNG, headers = {} } = {}) {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    type: 'basic',
    headers: { get: (k) => h.get(String(k).toLowerCase()) ?? null },
    arrayBuffer: async () => Uint8Array.from(body).buffer,
    text: async () => (typeof body === 'string' ? body : ''),
  };
}

async function setup(respond) {
  const t = await load({ api: async () => ({}) });
  t.setCfg({ url: 'https://bb.example.test', password: SECRET, pinned: true });
  t.registerSecret(SECRET);
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return respond(String(url), init);
  };
  return { t, calls, restore: () => (globalThis.fetch = realFetch) };
}

test('PNG bytes are written unchanged and reported', async () => {
  const { t, calls, restore } = await setup(() =>
    fakeResponse({
      headers: {
        'content-type': 'image/png',
        'content-disposition': 'attachment; filename="shot.png"',
      },
    })
  );
  try {
    await t.cmdAttachment([GUID], {});
    const written = [...t.files.entries()].find(([k]) => k.endsWith('/shot.png'));
    ok(written, `no file written: ${[...t.files.keys()]}`);
    const bytes = new Uint8Array(written[1]);
    is(Array.from(bytes), Array.from(PNG));
    is(Array.from(bytes.slice(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    ok(t.text().includes(`bytes: ${PNG.length}`), t.text());
    ok(t.text().includes('mime:  image/png'));
    ok(!t.text().includes(SECRET), 'password printed');
    ok(calls[0].url.includes(`/api/v1/attachment/${encodeURIComponent(GUID)}/download?password=`));
    is(calls[0].init.redirect, 'error');
  } finally {
    restore();
  }
});

test('--out wins and --json carries only guid, path, bytes, mime, name', async () => {
  const { t, restore } = await setup(() =>
    fakeResponse({ headers: { 'content-type': 'image/png; charset=x' } })
  );
  try {
    await t.cmdAttachment([GUID], { out: '/tmp/bb-test/out.png', json: true });
    ok(t.files.has('/tmp/bb-test/out.png'));
    is(t.out.length, 1);
    is(Object.keys(t.out[0]).sort(), ['bytes', 'guid', 'mime', 'name', 'path']);
    is(t.out[0].path, '/tmp/bb-test/out.png');
    is(t.out[0].mime, 'image/png');
    is(t.out[0].bytes, PNG.length);
  } finally {
    restore();
  }
});

test('a missing guid is a usage error and makes no request', async () => {
  const { t, calls, restore } = await setup(() => fakeResponse());
  try {
    await rejects(() => t.cmdAttachment([], {}), /usage: bluebubbles attachment <guid>/);
    is(calls.length, 0);
  } finally {
    restore();
  }
});

test('a server-supplied ../x.png does not escape the output directory', async () => {
  for (const name of ['../x.png', '/etc/x.png', '..\\x.png', 'a/../../x.png']) {
    const { t, restore } = await setup(() =>
      fakeResponse({
        headers: {
          'content-type': 'image/png',
          'content-disposition': `attachment; filename="${name}"`,
        },
      })
    );
    try {
      await t.cmdAttachment([GUID], { json: true });
      const out = t.out[0];
      const dir = out.path.slice(0, out.path.lastIndexOf('/'));
      ok(dir.startsWith('/tmp/bluebubbles-attachment-'), `${name} -> ${out.path}`);
      ok(!out.path.includes('..'), out.path);
      is(out.path, `${dir}/${out.name}`);
      ok(!out.name.includes('/'), out.name);
    } finally {
      restore();
    }
  }
});

test('401 and 403 go through the auth error without the password', async () => {
  for (const status of [401, 403]) {
    const { t, restore } = await setup(() =>
      fakeResponse({ status, body: `bad password=${SECRET}` })
    );
    try {
      let msg = '';
      try {
        await t.cmdAttachment([GUID], {});
      } catch (e) {
        msg = e.message;
      }
      ok(/Auth failed/.test(msg), msg);
      ok(!msg.includes(SECRET) && !t.text().includes(SECRET), 'leaked');
      is([...t.files.keys()].length, 0);
    } finally {
      restore();
    }
  }
});

test('a transport error embedding the URL and secret is redacted', async () => {
  const { t, restore } = await setup(() => {
    throw new Error(
      `fetch failed https://bb.example.test/x?password=${SECRET}&y=1 and ${SECRET_ENC}`
    );
  });
  t.registerSecret('p@ss w/rd+é');
  try {
    let msg = '';
    try {
      await t.cmdAttachment([GUID], {});
    } catch (e) {
      msg = e.message;
    }
    ok(msg.length > 0);
    ok(!msg.includes(SECRET), msg);
    ok(!msg.includes(SECRET_ENC), msg);
    ok(!msg.includes('password=' + SECRET));
    is([...t.files.keys()].length, 0);
  } finally {
    restore();
  }
});

test('404 says the attachment is not on the server and mentions private_api', async () => {
  const { t, restore } = await setup(() => fakeResponse({ status: 404, body: 'not found' }));
  try {
    await rejects(
      () => t.cmdAttachment([GUID], {}),
      /not on the BlueBubbles server[\s\S]*private_api/
    );
    is([...t.files.keys()].length, 0);
    ok(!t.text().includes('path:'));
  } finally {
    restore();
  }
});

test('a redirect is refused and nothing is written', async () => {
  const { t, calls, restore } = await setup(() => {
    throw Object.assign(new TypeError('fetch failed'), { cause: new Error('unexpected redirect') });
  });
  try {
    await rejects(() => t.cmdAttachment([GUID], {}), /answered with a redirect/);
    is(calls.length, 1);
    is([...t.files.keys()].length, 0);
  } finally {
    restore();
  }
});

test('messages prints each attachment guid and transfer name on its own line', async () => {
  const t = await load({
    api: async (_m, apiPath) => {
      if (apiPath === '/api/v1/chat/query') return { data: [{ guid: 'iMessage;-;a@b.test' }] };
      return {
        data: [
          {
            guid: 'm1',
            text: '',
            isFromMe: false,
            dateCreated: Date.now(),
            handle: { address: 'a@b.test' },
            chats: [{ guid: 'iMessage;-;a@b.test' }],
            attachments: [{ guid: GUID, transferName: 'IMG_0001.png' }],
          },
        ],
      };
    },
  });
  await t.cmdMessages(['iMessage;-;a@b.test'], {});
  ok(
    t.stdout.some((l) => l.includes(GUID) && l.includes('IMG_0001.png')),
    t.text()
  );
});

test('the attachment is written owner-only', async () => {
  const { t, restore } = await setup(() =>
    fakeResponse({
      headers: {
        'content-type': 'image/png',
        'content-disposition': 'attachment; filename="shot.png"',
      },
    })
  );
  try {
    await t.cmdAttachment([GUID], { out: '/tmp/bb-private/shot.png' });
    const write = t.log.find(
      (e) => e.kind === 'writeFile' && e.file === '/tmp/bb-private/shot.png'
    );
    ok(write, 'no write');
    is(write.options && write.options.mode, 0o600);
    const mode = t.log.find((e) => e.kind === 'chmod' && e.file === '/tmp/bb-private/shot.png');
    ok(mode, 'no chmod');
    is(mode.mode, 0o600);
  } finally {
    restore();
  }
});

function runBounded(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ code: null, stdout, stderr, timedOut: true });
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      stdout += d;
    });
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut: false });
    });
  });
}

test('yieldMacrotask does not keep the process alive', async () => {
  const script = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../scripts/bluebubbles'
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-yield-'));
  const runner = path.join(dir, 'yield-exit.jsh');
  const runnerSrc = [
    '#!/usr/bin/env jsh',
    "const fs = require('fs');",
    'let source = fs.readFileSync(' + JSON.stringify(script) + ', "utf8");',
    'const nl = source.indexOf(String.fromCharCode(10));',
    'if (source.startsWith("#!") && nl >= 0) source = source.slice(nl + 1);',
    'source = source.replace(/await main\\(\\);\\s*$/, "");',
    'const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;',
    'const yieldMacrotask = await new AsyncFunction(',
    "'require', 'process', 'console', 'URL', 'Buffer', 'fetch',",
    "source + String.fromCharCode(10) + 'return yieldMacrotask;'",
    ')(require, process, console, URL, Buffer, fetch);',
    'await yieldMacrotask();',
    "console.log('yield-done');",
    '',
  ].join('\n');
  fs.writeFileSync(runner, runnerSrc);
  const result = await runBounded('jsh', [runner], 8000);
  is(result.timedOut, false, result.stderr || result.stdout);
  is(result.code, 0, result.stderr || result.stdout);
  ok(result.stdout.includes('yield-done'), result.stdout);
});
