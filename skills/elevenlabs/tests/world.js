import { nodeFs } from './node-fs.js';
import { run } from './run.js';

export const KEY = 'sk_test_abcdefghijklmnopqrstuvwxyz0123456789';
export const STATE = '/home/tester/.local/state/elevenlabs/config.json';
export const AUDIO = new Uint8Array([73, 68, 51, 4, 0, 255, 216, 128]);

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

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function audio(bytes = AUDIO) {
  return new Response(bytes, { headers: { 'content-type': 'audio/mpeg' } });
}

export const API = 'https://api.elevenlabs.io';

export function redirectTo(location, status = 302) {
  return new Response(null, { status, headers: { location } });
}

const failure = (message, code) =>
  Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error(message), { code }),
  });

const NETWORKS = {
  browser: {
    refuses: ['manual'],
    redirected: () => failure('net-head: ECONNREFUSED', 'ECONNREFUSED'),
  },
  linked: {
    refuses: ['manual'],
    redirected: () => failure('net-head: EACCES', 'EACCES'),
  },
  host: { refuses: [], redirected: () => failure('unexpected redirect') },
  outdated: { refuses: ['manual', 'error'] },
};

export function site(routes, { network = 'browser' } = {}) {
  const calls = [];
  const { refuses, redirected } = NETWORKS[network];
  const fetch = async (url, init = {}) => {
    const { redirect = 'follow' } = init;
    if (refuses.includes(redirect)) throw failure(`redirect: ${redirect}: ENOTSUP`, 'ENOTSUP');
    const { origin, pathname, searchParams } = new URL(url);
    const where = origin === API ? pathname.replace('/v1', '') : `${origin}${pathname}`;
    const key = `${init.method || 'GET'} ${where}`;
    calls.push({
      key,
      url,
      origin,
      redirect,
      query: [...searchParams],
      headers: init.headers,
      body: init.body,
    });
    const route = routes[key];
    if (!route) return json({ detail: { message: `no route ${key}` } }, 404);
    const res = await route(url, init);
    const location = res.headers.get('location');
    if (!location || redirect === 'manual') return res;
    if (redirect === 'error') throw redirected();
    const next = new URL(location, url).href;
    return Object.defineProperties(await fetch(next, init), {
      redirected: { value: true, configurable: true },
      url: { value: next, configurable: true },
    });
  };
  return { calls, fetch };
}

export async function eleven(
  command,
  words,
  {
    routes = {},
    fs = nodeFs(),
    legacy = legacyStore(null),
    env = { ELEVENLABS_API_KEY: KEY },
    spawn,
    network,
  } = {}
) {
  const web = site(routes, { network });
  const spawned = [];
  const exec = {
    spawn: async (argv) => {
      spawned.push(argv);
      return spawn ? spawn(argv) : { stdout: '', stderr: '', exitCode: 0 };
    },
  };
  const r = await run(`scripts/${command}.jsh`, words, {
    env,
    fetch: web.fetch,
    modules: { 'sliccy:skill': { config: legacy.config }, 'sliccy:exec': exec, fs },
  });
  return { ...r, calls: web.calls, spawned, fs, legacy };
}
