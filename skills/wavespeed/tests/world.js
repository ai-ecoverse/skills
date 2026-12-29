import { nodeFs } from './node-fs.js';
import { run } from './run.js';

export const KEY = 'ws_test_abcdefghijklmnopqrstuvwxyz0123';
export const STATE = '/home/tester/.local/state/wavespeed/auth.json';
export const HOOK_URL = 'https://ntfy.sliccy.ai/hook/hook-secret-path-1';
export const SIGNING = 'whsec_c2lnbmluZy1zZWNyZXQtMDEyMzQ1Njc4OQ==';
export const MODEL = {
  model_id: 'acme/paint',
  base_price: 0.003,
  api_schema: {
    api_schemas: [
      {
        request_schema: {
          required: ['prompt'],
          properties: {
            prompt: { type: 'string' },
            steps: { type: 'integer' },
            refs: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    ],
  },
};
export const PNG = new Uint8Array([137, 80, 78, 71, 255, 0, 216, 128]);

export function legacyStore(initial, { readOnly = false } = {}) {
  let current = initial;
  const writes = [];
  return {
    writes,
    current: () => current,
    config: async (updates) => {
      if (updates) {
        if (readOnly) throw new Error('EACCES: permission denied');
        writes.push(updates);
        current = { ...(current || {}), ...updates };
      }
      return current;
    },
  };
}

function withParams(baseUrl, path, params) {
  const absolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(path);
  const url = absolute ? path : `${baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
  const query = new URLSearchParams(params || {}).toString();
  return query ? `${url}${url.includes('?') ? '&' : '?'}${query}` : url;
}

function httpModule(fetch) {
  const client = ({ baseUrl, token, retry = {} }) => {
    const request = async (method, path, { body, params } = {}) => {
      const url = withParams(baseUrl, path, params);
      const headers = { Authorization: `Bearer ${await token()}` };
      for (let attempt = 1; ; attempt++) {
        const res = await fetch(url, { method, headers, body });
        const text = await res.text();
        if (res.ok) {
          try {
            return JSON.parse(text);
          } catch {
            return text;
          }
        }
        if (attempt >= (retry.maxAttempts ?? 1) || !(retry.on || []).includes(res.status)) {
          const message = `HTTP ${res.status} ${res.statusText} ${url}: ${text}`;
          throw Object.assign(new Error(message), { status: res.status });
        }
      }
    };
    return Object.fromEntries(
      ['get', 'post', 'put', 'patch', 'delete'].map((verb) => [
        verb,
        (path, opts) => request(verb.toUpperCase(), path, opts),
      ])
    );
  };
  return { client };
}

export function gateway({ hooks = [], missing = false, setupNote = '' } = {}) {
  const ran = [];
  const answer = (argv, stdin) => {
    ran.push({ argv, stdin });
    const ok = (stdout, stderr = '') => ({ stdout, stderr, exitCode: 0 });
    if (missing) return { stdout: '', stderr: 'slicc: command not found', exitCode: 127 };
    const words = argv.slice(2).join(' ');
    if (words === 'setup') return ok('', setupNote);
    if (words === 'hook list --json') return ok(JSON.stringify({ hooks }));
    if (argv[2] === 'hook' && argv[3] === 'add') {
      hooks.push({ name: argv[4], topic: argv[4], url: HOOK_URL, signed: true, created: 1 });
      return ok(`${HOOK_URL}\n`);
    }
    return { stdout: '', stderr: `unexpected ${words}`, exitCode: 2 };
  };
  return {
    ran,
    hooks,
    exec: {
      spawn: async (argv) => answer(argv),
      start: (argv) => {
        let input = '';
        let end;
        const done = new Promise((resolve) => {
          end = resolve;
        });
        return {
          stdin: {
            write: (s) => {
              input += s;
            },
            end: () => end(answer(argv, input)),
          },
          done,
        };
      },
    },
  };
}

export async function wavespeed(
  words,
  {
    routes = {},
    fs = nodeFs(),
    legacy = legacyStore(null),
    env = { WAVESPEED_API_KEY: KEY },
    slicc = gateway(),
  } = {}
) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const { origin, pathname, searchParams } = new URL(url);
    const key = `${init.method || 'GET'} ${pathname.replace('/api/v3', '')}`;
    calls.push({
      key,
      origin,
      query: Object.fromEntries(searchParams),
      auth: init.headers?.Authorization,
      body: init.body,
    });
    const route =
      routes[key] || (key === 'GET /models' ? { data: [MODEL] } : [404, { message: 'no route' }]);
    if (typeof route === 'function') return route(url, init);
    const [status, body] = Array.isArray(route) ? route : [200, route];
    return new Response(JSON.stringify(body), { status });
  };
  const r = await run('scripts/wavespeed.jsh', words, {
    env,
    fetch,
    modules: {
      'sliccy:http': httpModule(fetch),
      'sliccy:skill': { config: legacy.config },
      'sliccy:time': { ago: () => new Date('2026-12-29T00:00:00Z') },
      'sliccy:exec': slicc.exec,
      fs,
    },
  });
  return { ...r, calls, fs, legacy, slicc };
}

export const posts = (r) => r.calls.filter((c) => c.key.startsWith('POST'));
