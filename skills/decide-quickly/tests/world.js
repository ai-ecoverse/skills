import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as hostMod from '../scripts/host.js';
import { run } from './run.js';

export const host = hostMod.default || hostMod;

export async function withWorld({ hub = {}, stdin, gpu = false } = {}, work) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decide-quickly-'));
  const saved = {
    fetch: globalThis.fetch,
    readFileSync: fs.readFileSync,
    cache: process.env.XDG_CACHE_HOME,
    tty: Object.getOwnPropertyDescriptor(process.stdin, 'isTTY'),
  };
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    const answer = hub[url] ?? { status: 404 };
    const { status = 200, location, body = '' } = answer.status ? answer : { body: answer };
    const headers = location ? { location } : {};
    return {
      ok: status < 300,
      status,
      headers: { get: (name) => headers[name] ?? null },
      arrayBuffer: async () => new TextEncoder().encode(body).buffer,
    };
  };
  fs.readFileSync = (target, ...rest) =>
    target === 0 ? (stdin ?? '') : saved.readFileSync(target, ...rest);
  process.env.XDG_CACHE_HOME = path.join(dir, 'cache');
  Object.defineProperty(process.stdin, 'isTTY', {
    value: stdin === undefined,
    configurable: true,
  });
  const ort = { InferenceSession: { create: async (graph) => ({ graph }) } };
  const loaded = [];
  const world = {
    dir,
    requests,
    loaded,
    cache: (...parts) => path.join(dir, 'cache', 'decide-quickly', ...parts),
    file: (name, text) => {
      const target = path.join(dir, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
      return target;
    },
    run: (script, words, modules) =>
      run(`scripts/${script}.jsh`, words, {
        modules: {
          './host.js': {
            ...host,
            hasWebGpu: () => gpu,
            loadOrt: async (kind) => {
              loaded.push(kind);
              return ort;
            },
          },
          crypto: { createHash: () => ({ update: (b) => ({ digest: () => `sha:${b}` }) }) },
          ...modules,
        },
      }),
  };
  try {
    return await work(world);
  } finally {
    globalThis.fetch = saved.fetch;
    fs.readFileSync = saved.readFileSync;
    if (saved.cache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = saved.cache;
    delete process.stdin.isTTY;
    if (saved.tty) Object.defineProperty(process.stdin, 'isTTY', saved.tty);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
