import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const HOUR = Math.floor(Date.now() / 1000) + 3600;
const KEY = 'x-accesstoken-outlook.office.com';

function jwt(claims) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const defaults = { aud: 'https://outlook.office.com', scp: 'Mail.Read', exp: HOUR };
  return `${part({ alg: 'none' })}.${part({ ...defaults, ...claims })}.sig`;
}

const entry = (secret, more = {}) =>
  JSON.stringify({ secret, target: 'Mail.Read', expiresOn: String(HOUR), ...more });

function outlookTab(cache, live = null) {
  const localStorage = Object.assign(Object.create({ getItem: (k) => cache[k] ?? null }), cache);
  const decoded = (value) =>
    typeof value === 'string' && /^[[{"]/.test(value) ? JSON.parse(value) : value;
  return {
    findTab: async () => ({ targetId: 'T1' }),
    eval: async (_tab, source) => {
      if (source.includes('accesstoken')) {
        return decoded(new Function('localStorage', `return ${source}`)(localStorage));
      }
      return source.includes('__owaTok||null') ? live : 'hooked';
    },
  };
}

async function mail(browser, good) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'outlook-test-'));
  const tried = [];
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => real(fn, ms === 1000 ? 0 : ms, ...rest);
  try {
    const r = await run('scripts/outlook.jsh', ['mail', '--json'], {
      env: { XDG_DATA_HOME: home },
      modules: { fs, os, 'sliccy:browser': browser },
      fetch: async (_url, { headers }) => {
        const token = headers.Authorization.slice('Bearer '.length);
        tried.push(token);
        return token === good
          ? { ok: true, status: 200, json: async () => ({ value: [{ Id: 'm1' }] }) }
          : { ok: false, status: 401, statusText: 'Unauthorized', text: async () => '' };
      },
    });
    const file = path.join(home, 'outlook/token');
    return { ...r, tried, kept: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null };
  } finally {
    globalThis.setTimeout = real;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('mail uses the widest live token of the plaintext MSAL cache', async () => {
  const good = jwt({});
  const browser = outlookTab({
    [`${KEY}-1`]: entry(good, { target: 'Mail.Read Calendars.Read' }),
    [`${KEY}-2`]: entry('narrow'),
    [`${KEY}-3`]: entry('expired', { target: 'a b c', expiresOn: '1' }),
    'x-accesstoken-other': entry('other', { target: 'a b c d' }),
  });
  const r = await mail(browser, good);
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), [{ Id: 'm1' }]);
  is(r.tried, [good]);
  is(r.kept, good);
});

test('an encrypted cache falls back to the captured Authorization header', async () => {
  const good = jwt({});
  const r = await mail(outlookTab({ [KEY]: '{"id":"k","data":"sealed"}' }, good), good);
  is(r.exitCode, 0, r.stderr);
  is(r.tried, [good]);
});

test('a cached token that Outlook rejects is replaced by the captured one', async () => {
  const good = jwt({});
  const graph = jwt({ aud: 'https://graph.microsoft.com' });
  const cache = { 'x-accesstoken-graph.microsoft.com': entry(graph) };
  const r = await mail(outlookTab(cache, good), good);
  is(r.exitCode, 0, r.stderr);
  is(r.tried, [graph, good]);
  is(r.kept, good);
});

test('without any token mail says to open Outlook', async () => {
  const r = await mail(outlookTab({}), 'none');
  is(r.exitCode, 1);
  ok(r.stderr.includes('Open Outlook at https://outlook.office.com'), r.stderr);
  is(r.tried, []);
});
