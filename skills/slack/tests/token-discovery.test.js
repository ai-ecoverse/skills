import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { is, ok } from 'tst';
import { readScript } from './script.js';

const SCRIPT = fileURLToPath(new URL('../scripts/slack.jsh', import.meta.url));
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const GRID = 'E23RE8G4F';
const HOME_ORG = 'E06V3987PMY';
const TS = '1797338944.339319';

class NodeExitError extends Error {
  constructor(code) {
    super(`exit ${code}`);
    this.name = 'NodeExitError';
    this.exitCode = code;
  }
}

const team = (id, token) => [id, { id, name: id, token }];
const config = (ids, extra = {}) => ({
  teams: Object.fromEntries(ids.map((id) => team(id, `xoxc-${id}`))),
  ...extra,
});

async function slack(argv, o) {
  const tabs = o.tabs;
  const reads = [];
  const calls = [];
  const out = [];
  const err = [];
  const browser = {
    async findTab(query = {}) {
      const re = query.urlMatch ? new RegExp(query.urlMatch) : null;
      return tabs.find((t) => !re || re.test(t.url)) || null;
    },
    async localStorage(tab, key) {
      if (key !== 'localConfig_v2') return null;
      const n = reads.filter((r) => r === tab.targetId).length;
      reads.push(tab.targetId);
      const value = o.config(tab, n);
      if (value instanceof Error) throw value;
      return JSON.stringify(value);
    },
    async fetch(tab, url, opts) {
      const params = new URLSearchParams(opts.body);
      calls.push({ tab: tab.targetId, url, token: params.get('token') });
      return {
        body: {
          ok: true,
          messages: [{ ts: TS, user: 'U1', text: 'hello grid', thread_ts: TS }],
        },
      };
    },
    cookie: async () => null,
  };
  const req = (id) => {
    if (id === 'sliccy:browser') return browser;
    if (id === 'path') return path;
    if (id === 'os') return os;
    if (id === 'fs') return {};
    if (id === 'child_process') return {};
    if (id === 'sliccy:exec') return {};
    throw new Error(`unexpected require(${id})`);
  };
  let exitCode = 0;
  const proc = {
    argv: ['node', SCRIPT, ...argv],
    env: { HOME: '/home/tester', SLICC_CDP_URL: 'http://127.0.0.1:9222' },
    versions: { node: '24.0.0', jsh: '0.64.0' },
    pid: 1,
    exit: (code = 0) => {
      throw new NodeExitError(code);
    },
    on: () => {},
    off: () => {},
  };
  const cons = {
    log: (...a) => out.push(a.join(' ')),
    info: (...a) => out.push(a.join(' ')),
    error: (...a) => err.push(a.join(' ')),
    warn: (...a) => err.push(a.join(' ')),
  };
  const run = new AsyncFunction(
    'require',
    'process',
    'console',
    '__dirname',
    '__filename',
    readScript(SCRIPT)
  );
  await run(req, proc, cons, path.dirname(SCRIPT), SCRIPT).catch((e) => {
    if (e && e.name === 'NodeExitError') exitCode = e.exitCode;
    else throw e;
  });
  return { exitCode, calls, reads, out: out.join('\n'), err: err.join('\n') };
}

const homeTab = { targetId: 'home', url: `https://app.slack.com/client/${HOME_ORG}/C1` };
const gridTab = { targetId: 'grid', url: `https://app.slack.com/client/${GRID}/D1` };
const thread = ['--ws', GRID, 'thread', 'CBKAMHA77', TS];

test('a Grid org that localConfig_v2 lists late is read once Slack writes it', async () => {
  const r = await slack(thread, {
    tabs: [homeTab, gridTab],
    config: (_tab, n) => (n < 2 ? config([HOME_ORG]) : config([HOME_ORG, GRID])),
  });
  is(r.exitCode, 0);
  ok(r.out.includes('hello grid'));
  is(r.calls[0].token, `xoxc-${GRID}`);
});

test('the tab scoped to the workspace answers when the first tab is stale', async () => {
  const r = await slack(thread, {
    tabs: [homeTab, gridTab],
    config: (tab) => (tab.targetId === 'grid' ? config([HOME_ORG, GRID]) : config([HOME_ORG])),
  });
  is(r.exitCode, 0);
  is(r.calls[0].tab, 'grid');
});

test('a workspace waiting for re-authentication is named as such', async () => {
  const r = await slack(thread, {
    tabs: [homeTab, gridTab],
    config: () => config([HOME_ORG], { pendingAuthTeams: [GRID] }),
  });
  is(r.exitCode, 1);
  ok(r.err.includes(`No token for workspace ${GRID}`));
  ok(r.err.includes('pendingAuthTeams'));
  is(r.calls.length, 0);
});

test('a workspace absent from localConfig_v2 lists what is signed in and the tab to open', async () => {
  const r = await slack(thread, { tabs: [homeTab], config: () => config([HOME_ORG]) });
  is(r.exitCode, 1);
  ok(r.err.includes(`localConfig_v2 lists 1 signed-in workspaces (${HOME_ORG})`));
  ok(r.err.includes('no tab on it is open'));
  ok(r.err.includes(`https://app.slack.com/client/${GRID}`));
});

test('a refused or failing storage read is reported with its cause', async () => {
  const r = await slack(thread, {
    tabs: [homeTab, gridTab],
    config: () => new Error('surface is protected'),
  });
  is(r.exitCode, 1);
  ok(r.err.includes('could not read localConfig_v2'));
  ok(r.err.includes('surface is protected'));
});
