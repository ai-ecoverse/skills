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

export function site(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const { pathname, searchParams } = new URL(url);
    const key = `${init.method || 'GET'} ${pathname.replace('/v1', '')}`;
    calls.push({ key, url, query: [...searchParams], headers: init.headers, body: init.body });
    const route = routes[key];
    if (!route) return json({ detail: { message: `no route ${key}` } }, 404);
    return route(url, init);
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
  } = {}
) {
  const web = site(routes);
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
