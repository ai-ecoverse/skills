import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as coreMod from '../scripts/intent-core.js';

export const core = coreMod.default || coreMod;
export const TAB = 'AB12';

export async function withHome(work) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intent-test-'));
  const names = ['XDG_STATE_HOME', 'XDG_CACHE_HOME', 'TMPDIR'];
  const saved = names.map((name) => process.env[name]);
  names.forEach((name) => {
    process.env[name] = path.join(dir, name);
    fs.mkdirSync(process.env[name]);
  });
  try {
    return await work({ dir, state: path.join(process.env.XDG_STATE_HOME, 'intent') });
  } finally {
    names.forEach((name, i) => {
      if (saved[i] === undefined) delete process.env[name];
      else process.env[name] = saved[i];
    });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export const browserOf = (scan = [], born = {}) => ({
  eval: async (tab, expression) => {
    if (expression === 'performance.timeOrigin') return born[tab.targetId]?.();
    if (expression.includes('function scan')) return scan;
    if (expression.includes('readyState')) return 'complete';
    if (expression.includes('innerWidth'))
      return { width: 1280, height: 800, scrollY: 0, scrollHeight: 800 };
    return [];
  },
});

export function engine({
  snapshot = '',
  scan = { clickable: [], disambiguation: [] },
  probabilities = {},
  replies = {},
  born,
  callLog,
  startServer,
  pause = () => new Promise((r) => setTimeout(r, 1)),
} = {}) {
  const spawned = [];
  const asked = [];
  const exec = {
    spawn: async (argv) => {
      spawned.push(argv);
      const given = replies[argv[1]];
      const reply = Array.isArray(given) ? given.shift() : given;
      if (reply) return { exitCode: 0, stdout: '', stderr: '', ...reply };
      const known = { snapshot, 'tab-list': `1: [${TAB}] https://x.example/ "x" (active)` };
      return { exitCode: 0, stdout: known[argv[1]] ?? '', stderr: '' };
    },
  };
  const browser = browserOf(scan, born);
  const system1 = {
    name: 'kev test',
    key: '4b-vision',
    vision: false,
    intent: {},
    ask: async (body) => {
      asked.push(body);
      return { answers: { action: { probabilities } } };
    },
  };
  return {
    ...core.createIntent({ exec, fs, browser, system1, callLog, pause, startServer }),
    spawned,
    asked,
    acted: () =>
      spawned.filter(
        (argv) => argv[0] === 'playwright-cli' && !['snapshot', 'tab-list'].includes(argv[1])
      ),
  };
}
