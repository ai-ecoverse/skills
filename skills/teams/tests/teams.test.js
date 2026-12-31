// teams.test.js — tst suite for the SLICC 7 parts of teams.jsh: packaging,
// where state lives, the ntfy URL check and the per-phrase environment.
// Run from skills/teams/:  tst tests/teams.test.js

import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { exitStub, load } from './extract.js';
import { readScript } from './script.js';

const ROOT = process.cwd();
const RAW = readFileSync(path.join(ROOT, 'scripts/teams.jsh'), 'utf8');
const SOURCE = readScript(path.join(ROOT, 'scripts/teams.jsh'));
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

test('package maps teams to its script; the script has the jsh hashbang', () => {
  is(pkg.bin, { teams: 'scripts/teams.jsh' });
  ok(pkg.files.includes('scripts') && pkg.files.includes('SKILL.md'));
  ok(/^\d+\.\d+\.\d+$/.test(pkg.dependencies['@ai-ecoverse/sliccy-browser'] ?? ''));
  ok(RAW.startsWith('#!/usr/bin/env jsh\n'));
});

test('nothing left from SLICC 6: no /shared paths, no webhook command, no CDP buffer seed', () => {
  ok(!/['"`]\/shared\//.test(SOURCE), 'no /shared path literals');
  ok(!/webhook (create|delete)/.test(SOURCE));
  ok(!/playwright-cli requests|request-body/.test(SOURCE));
});

test('teams.cloud.microsoft is a Teams host, and the first one tried', () => {
  ok(/const TEAMS_HOSTS = \['teams\.cloud\.microsoft'/.test(SOURCE));
  const { isTeamsHost } = load(SOURCE, ['isTeamsHost'], {
    TEAMS_HOSTS: ['teams.cloud.microsoft', 'teams.microsoft.com', 'teams.live.com'],
  });
  ok(isTeamsHost('teams.cloud.microsoft'));
  ok(!isTeamsHost('login.microsoftonline.com'));
});

test('stateDir: TEAMS_STATE_DIR, then XDG_STATE_HOME, then ~/.local/state/teams', () => {
  const { stateDir } = load(SOURCE, ['stateDir'], {});
  is(stateDir({ TEAMS_STATE_DIR: '/s', XDG_STATE_HOME: '/x', HOME: '/h' }), '/s');
  is(stateDir({ XDG_STATE_HOME: '/x', HOME: '/h' }), '/x/teams');
  is(stateDir({ HOME: '/h' }), '/h/.local/state/teams');
});

test('ntfyUrl accepts https only, without credentials', () => {
  const { ntfyUrl } = load(SOURCE, ['ntfyUrl'], {});
  is(ntfyUrl('https://ntfy.sliccy.ai/hook/abc'), 'https://ntfy.sliccy.ai/hook/abc');
  is(ntfyUrl('http://ntfy.sliccy.ai/hook/abc'), null);
  is(ntfyUrl('https://u:p@ntfy.sh/t'), null);
  is(ntfyUrl('not a url'), null);
  is(ntfyUrl(true), null, 'true is not a URL: a bare --ntfy goes to autoNtfy instead');
});

function fakeSlicc({ hooks = [], setupFails = false, addRace = null, missing = false } = {}) {
  const calls = [];
  const spawn = async (argv) => {
    calls.push(argv);
    if (missing) return { stdout: '', stderr: 'slicc: command not found\n', exitCode: 127 };
    is(argv.slice(0, 2), ['slicc', 'ntfy'], 'teams only runs slicc ntfy');
    const [sub, op, name, flag, topic] = argv.slice(2);
    if (sub === 'setup' && argv.length === 3) {
      if (setupFails)
        return { stdout: '', stderr: "slicc ntfy: the local tray isn't connected\n", exitCode: 1 };
      return {
        stdout: '',
        stderr: 'slicc: ntfy already uses https://ntfy.sliccy.ai as kernel:u\n',
        exitCode: 0,
      };
    }
    if (sub === 'hook' && op === 'list' && name === '--json')
      return { stdout: `${JSON.stringify({ hooks })}\n`, stderr: '', exitCode: 0 };
    if (sub === 'hook' && op === 'add' && flag === '--topic') {
      if (addRace) hooks.push(addRace);
      if (hooks.some((h) => h.name === name))
        return {
          stdout: '',
          stderr: `slicc ntfy: a hook named ${name} already exists\n`,
          exitCode: 1,
        };
      const url = `https://ntfy.sliccy.ai/hook/h${hooks.length + 1}`;
      hooks.push({ name, topic, url, signed: false, created: 1 });
      return { stdout: `${url}\n`, stderr: '', exitCode: 0 };
    }
    return {
      stdout: '',
      stderr: `slicc ntfy: unknown command ${JSON.stringify(argv.slice(2))}\n`,
      exitCode: 2,
    };
  };
  return { calls, hooks, exec: { spawn } };
}

const NTFY_FNS = ['ntfyUrl', 'sliccNtfy', 'ntfyHook', 'autoNtfy'];
const NTFY_CONSTS = { NTFY_HOOK: 'teams' };

test('autoNtfy runs slicc ntfy setup, then makes the hook teams on topic teams', async () => {
  const slicc = fakeSlicc();
  const { autoNtfy } = load(SOURCE, NTFY_FNS, { ...NTFY_CONSTS, exec: slicc.exec, ...exitStub() });
  is(await autoNtfy(), 'https://ntfy.sliccy.ai/hook/h1');
  is(slicc.calls, [
    ['slicc', 'ntfy', 'setup'],
    ['slicc', 'ntfy', 'hook', 'list', '--json'],
    ['slicc', 'ntfy', 'hook', 'add', 'teams', '--topic', 'teams'],
  ]);
});

test('autoNtfy reuses an existing teams hook and runs setup again, which is idempotent', async () => {
  const slicc = fakeSlicc({
    hooks: [
      { name: 'github', topic: 'github', url: 'https://ntfy.sliccy.ai/hook/g', signed: true },
      { name: 'teams', topic: 'teams', url: 'https://ntfy.sliccy.ai/hook/t', signed: false },
    ],
  });
  const { autoNtfy } = load(SOURCE, NTFY_FNS, { ...NTFY_CONSTS, exec: slicc.exec, ...exitStub() });
  is(await autoNtfy(), 'https://ntfy.sliccy.ai/hook/t');
  is(await autoNtfy(), 'https://ntfy.sliccy.ai/hook/t');
  is(slicc.calls.filter((a) => a[2] === 'setup').length, 2, 'setup runs on every start');
  ok(!slicc.calls.some((a) => a[3] === 'add'), 'no second hook');
});

test('autoNtfy takes the hook another start made between its list and its add', async () => {
  const slicc = fakeSlicc({
    addRace: {
      name: 'teams',
      topic: 'teams',
      url: 'https://ntfy.sliccy.ai/hook/other',
      signed: false,
    },
  });
  const { autoNtfy } = load(SOURCE, NTFY_FNS, { ...NTFY_CONSTS, exec: slicc.exec, ...exitStub() });
  is(await autoNtfy(), 'https://ntfy.sliccy.ai/hook/other');
  is(slicc.calls.filter((a) => a[3] === 'list').length, 2, 'listed again after the add lost');
});

test('autoNtfy refuses a signed or retargeted teams hook, a failed setup, a non-https URL and a shell without slicc', async () => {
  const cases = [
    [
      {
        hooks: [
          { name: 'teams', topic: 'teams', url: 'https://ntfy.sliccy.ai/hook/t', signed: true },
        ],
      },
      /has a secret[\s\S]*slicc ntfy hook rm teams` and run again/,
    ],
    [
      {
        hooks: [
          {
            name: 'teams',
            topic: 'elsewhere',
            url: 'https://ntfy.sliccy.ai/hook/t',
            signed: false,
          },
        ],
      },
      /another topic[\s\S]*slicc ntfy hook rm teams/,
    ],
    [
      {
        hooks: [
          { name: 'teams', topic: 'teams', url: 'http://ntfy.sliccy.ai/hook/t', signed: false },
        ],
      },
      /isn't https/,
    ],
    [{ setupFails: true }, /slicc ntfy setup failed: slicc ntfy: the local tray isn't connected/],
    [{ missing: true }, /--ntfy=<https URL>/],
  ];
  for (const [opts, want] of cases) {
    const slicc = fakeSlicc(opts);
    const stub = exitStub();
    const { autoNtfy } = load(SOURCE, NTFY_FNS, { ...NTFY_CONSTS, exec: slicc.exec, ...stub });
    let threw = null;
    try {
      await autoNtfy();
    } catch (e) {
      threw = e;
    }
    ok(
      threw && threw.name === 'NodeExitError',
      `died for ${JSON.stringify(opts)}, saw ${threw && threw.message}`
    );
    ok(want.test(stub.dies[0] || ''), `${want} in ${JSON.stringify(stub.dies)}`);
    if (opts.hooks)
      ok(!slicc.calls.some((a) => a[3] === 'add'), 'never adds over an existing hook');
  }
});

test('ntfyWebhookFile writes ~/.slicc/webhooks/teams.json for the cone once, private, and keeps an existing one', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'teams-home-'));
  try {
    const { ntfyWebhookFile } = load(SOURCE, ['ntfyWebhookFile'], {
      ...NTFY_CONSTS,
      require: createRequire(import.meta.url),
      process: { env: { HOME: home } },
    });
    const file = path.join(home, '.slicc/webhooks/teams.json');
    is(ntfyWebhookFile(), { file, written: true });
    is(JSON.parse(readFileSync(file, 'utf8')).target, 'cone');
    ok(typeof JSON.parse(readFileSync(file, 'utf8')).message === 'string');
    is(statSync(file).mode & 0o777, 0o600);
    writeFileSync(file, '{"target":"mine"}');
    is(ntfyWebhookFile(), { file, written: false });
    is(readFileSync(file, 'utf8'), '{"target":"mine"}', "the user's own file is kept");

    const blocked = path.join(home, 'blocked');
    writeFileSync(blocked, '');
    const stub = exitStub();
    const api = load(SOURCE, ['ntfyWebhookFile'], {
      ...NTFY_CONSTS,
      ...stub,
      require: createRequire(import.meta.url),
      process: { env: { HOME: blocked } },
    });
    let threw = null;
    try {
      api.ntfyWebhookFile();
    } catch (e) {
      threw = e;
    }
    ok(threw && threw.name === 'NodeExitError', `saw ${threw}`);
    ok(
      /^Can't write .*blocked\/\.slicc\/webhooks\/teams\.json: /.test(stub.dies[0] || ''),
      `saw ${JSON.stringify(stub.dies)}`
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

function startScope(ntfy, slicc, stub) {
  const log = [];
  const touched = [];
  const saved = [];
  const scope = {
    ...NTFY_CONSTS,
    ...stub,
    NTFY_SUB: new Function(
      'NTFY_HOOK',
      `${/^const NTFY_SUB = .*$/m.exec(SOURCE)[0]} return NTFY_SUB;`
    )('teams'),
    positional: ['start'],
    flags: { ntfy },
    exec: slicc.exec,
    require: (m) => (m === 'fs' ? { existsSync: () => false } : null),
    console: { log: (m) => log.push(String(m)) },
    findMeetingTab: async () => ({ targetId: 'M' }),
    enableLiveCaptions: async () => {
      touched.push('captions');
      return 'enabled';
    },
    browser: {
      evalAsync: async () => {
        touched.push('collector');
        return { buffer: [] };
      },
    },
    CAP_COLLECTOR_JS: '',
    _readTranscribeState: () => ({}),
    _writeTranscribeState: (s) => saved.push(s),
    _safePath: (v) => v,
    DEFAULT_SHOTS_DIR: '/s',
    setCollectorWebhook: async (_t, u) => touched.push(`webhook ${u}`),
    ntfyWebhookFile: () => ({ file: '/h/.slicc/webhooks/teams.json', written: true }),
  };
  return { scope, log, touched, saved };
}

test('transcribe start --ntfy wires the teams hook and prints the ntfy sub line', async () => {
  const slicc = fakeSlicc();
  const { scope, log, touched, saved } = startScope(true, slicc, exitStub());
  const { cmdTranscribe } = load(SOURCE, ['cmdTranscribe', ...NTFY_FNS], scope);
  await cmdTranscribe();
  ok(touched.includes('webhook https://ntfy.sliccy.ai/hook/h1'), `saw ${JSON.stringify(touched)}`);
  is(saved[0].ntfyUrl, 'https://ntfy.sliccy.ai/hook/h1');
  ok(
    log.includes(`  ntfy sub teams 'agent send cone --lick=webhook --source teams "$NTFY_RAW"'`),
    `saw ${JSON.stringify(log)}`
  );
  ok(
    log.some((l) => l.startsWith('Wrote /h/.slicc/webhooks/teams.json')),
    `saw ${JSON.stringify(log)}`
  );
});

test('transcribe start --ntfy fails before it touches the meeting, and an explicit URL needs no slicc', async () => {
  const failing = fakeSlicc({ setupFails: true });
  const stub = exitStub();
  const run = startScope(true, failing, stub);
  const { cmdTranscribe } = load(SOURCE, ['cmdTranscribe', ...NTFY_FNS], run.scope);
  let threw = null;
  try {
    await cmdTranscribe();
  } catch (e) {
    threw = e;
  }
  ok(
    threw && /slicc ntfy setup failed/.test(stub.dies[0] || ''),
    `saw ${JSON.stringify(stub.dies)}`
  );
  is(run.touched, [], 'captions and collector untouched');

  for (const bad of ['http://ntfy.sliccy.ai/hook/x', 'https://u:p@ntfy.sliccy.ai/hook/x', '']) {
    const s = exitStub();
    const r = startScope(bad, fakeSlicc({ missing: true }), s);
    const api = load(SOURCE, ['cmdTranscribe', ...NTFY_FNS], r.scope);
    await api.cmdTranscribe().catch(() => {});
    ok(
      /--ntfy takes an https URL/.test(s.dies[0] || ''),
      `refused ${JSON.stringify(bad)}, saw ${JSON.stringify(s.dies)}`
    );
    is(r.touched, []);
  }

  const explicit = fakeSlicc({ missing: true });
  const mine = startScope('https://ntfy.sliccy.ai/hook/mine', explicit, exitStub());
  await load(SOURCE, ['cmdTranscribe', ...NTFY_FNS], mine.scope).cmdTranscribe();
  is(explicit.calls, [], 'an explicit URL never runs slicc');
  ok(
    mine.touched.includes('webhook https://ntfy.sliccy.ai/hook/mine'),
    `saw ${JSON.stringify(mine.touched)}`
  );
  ok(!mine.log.some((l) => l.includes('ntfy sub')), 'no sub line for a URL the caller brought');
});

test('phraseEnv passes the phrase as data in TEAMS_* variables', () => {
  const { phraseEnv } = load(SOURCE, ['phraseEnv'], {});
  const e = phraseEnv({ author: 'A', text: '$(rm -rf /)', ts: Date.UTC(2026, 10, 27, 9, 0, 0) });
  is(e.TEAMS_TEXT, '$(rm -rf /)');
  is(e.TEAMS_AUTHOR, 'A');
  is(e.TEAMS_TS, '2026-11-27T09:00:00.000Z');
  is(JSON.parse(e.TEAMS_RAW).text, '$(rm -rf /)');
});

test("findTeamsTab reuses its own saved tab and never picks one of the user's", async () => {
  const opened = [];
  const scope = {
    flags: {},
    TEAMS_URL: 'https://teams.cloud.microsoft/',
    _readState: () => ({ targetId: 'OWN' }),
    _writeState: () => {},
    isTeamsHost: (h) => h === 'teams.cloud.microsoft',
    _targetId: (t) => t.targetId,
    sleep: async () => {},
    die: (m) => {
      throw new Error(m);
    },
    browser: {
      eval: async (t) => (t.targetId === 'OWN' ? 'teams.cloud.microsoft' : ''),
      ensureTab: async (u, o) => {
        opened.push([u, o]);
        return { targetId: 'NEW' };
      },
      findTab: async () => {
        throw new Error("must not look for the user's tabs");
      },
    },
  };
  const { findTeamsTab } = load(SOURCE, ['findTeamsTab'], scope);
  is(await findTeamsTab(), { targetId: 'OWN' });
  is(opened.length, 0);
  scope._readState = () => ({});
  scope.browser.eval = async (t) => (t.targetId === 'NEW' ? 'teams.cloud.microsoft' : '');
  is(await findTeamsTab(), { targetId: 'NEW' });
  is(opened.length, 1, 'opened a new background tab');
});

// ── meeting tab ───────────────────────────────────────────────────────────────

const TAB_LIST = `8: [AAA111AA] https://teams.cloud.microsoft/ "(3) Chat | Someone | Microsoft Teams"
9: [0FF999AA] https://teams.cloud.microsoft/ "(3) Chat | Someone | Microsoft Teams" (active)
12: [ABC222AA] https://teams.cloud.microsoft/ "Meeting with Ops | Microsoft Teams"
13: [DEF333AA] https://example.com/ "Other"`;

test('parseTabList reads playwright-cli tab-list lines', () => {
  const { parseTabList } = load(SOURCE, ['parseTabList'], {});
  const tabs = parseTabList(TAB_LIST);
  is(tabs.length, 4);
  is(tabs[2], {
    targetId: 'ABC222AA',
    url: 'https://teams.cloud.microsoft/',
    title: 'Meeting with Ops | Microsoft Teams',
  });
});

test("pickMeetingTab skips teams' own tab, even listed first, and prefers a meeting", () => {
  const { pickMeetingTab } = load(SOURCE, ['pickMeetingTab'], {});
  const own = { targetId: 'OWN', title: 'Chat' };
  is(
    pickMeetingTab(
      [own, { targetId: 'U1', title: 'Chat' }, { targetId: 'M', title: 'Meeting with Ops' }],
      'OWN'
    ).targetId,
    'M'
  );
  is(
    pickMeetingTab([own, { targetId: 'U1', title: 'Chat' }], 'OWN').targetId,
    'U1',
    'the user tab behind our own one'
  );
  is(pickMeetingTab([own], 'OWN'), null);
});

test('findMeetingTab lists every Teams tab, not just the first per host', async () => {
  const scope = {
    flags: {},
    TEAMS_URL: 'https://teams.cloud.microsoft/',
    TEAMS_HOSTS: ['teams.cloud.microsoft'],
    _readState: () => ({ targetId: '0FF999AA' }),
    exec: {
      spawn: async (argv) =>
        argv[1] === 'tab-list'
          ? {
              exitCode: 0,
              stdout: TAB_LIST.replace('[AAA111AA]', '[0FF999AA]').replace(
                '9: [0FF999AA]',
                '9: [AAA111AA]'
              ),
            }
          : { exitCode: 1 },
    },
    browser: {
      findTab: async () => {
        throw new Error('findTab must not be used when tab-list works');
      },
    },
    die: (m) => {
      throw new Error(m);
    },
  };
  const api = load(
    SOURCE,
    [
      'parseTabList',
      'hostOf',
      'isTeamsHost',
      'listTeamsTabs',
      'pickMeetingTab',
      'findMeetingTab',
      '_targetId',
    ],
    scope
  );
  is(await api.findMeetingTab(), { targetId: 'ABC222AA' });
});

// ── sign-in bootstrap ─────────────────────────────────────────────────────────

test('reloadAndHook reloads, installs the hook in the new document, then waits for the web client', async () => {
  const evals = [];
  let doc = 'old';
  let polls = 0;
  const browser = {
    eval: async (_tab, js) => {
      evals.push(js);
      if (js.includes('location.reload()')) {
        doc = 'loading';
        return 'ok';
      }
      if (js.includes("window.__sliccTeamsOld) return 'old'")) {
        if (doc === 'loading') {
          doc = 'new';
          throw new Error('navigating');
        }
        return 'hooked';
      }
      if (js.includes('__sliccTeamsAuthAll')) {
        polls++;
        return polls >= 3;
      }
      return null;
    },
  };
  const { reloadAndHook } = load(SOURCE, ['reloadAndHook'], {
    browser,
    sleep: async () => {},
    AUTH_PREAMBLE: '/*preamble*/',
  });
  is(await reloadAndHook({ targetId: 'OWN' }), true);
  ok(evals[0].includes('location.reload()'), 'reloads first');
  ok(
    evals.some((js) => js.includes('/*preamble*/')),
    'installs the auth preamble'
  );
  is(polls, 3, 'waited until the Teams web client sign-in arrived');
});

test('reloadAndHook gives up when no sign-in arrives', async () => {
  const browser = {
    eval: async (_t, js) =>
      js.includes("return 'old'") ? 'hooked' : js.includes('__sliccTeamsAuthAll') ? false : 'ok',
  };
  const { reloadAndHook } = load(SOURCE, ['reloadAndHook'], {
    browser,
    sleep: async () => {},
    AUTH_PREAMBLE: '',
  });
  is(await reloadAndHook({ targetId: 'OWN' }), false);
});

// ── the in-page token code, run against a fake page ──────────────────────────

const PREAMBLE = /const AUTH_PREAMBLE = `([\s\S]*?)\n`;/.exec(SOURCE)[1];
const WEB = '5e3ce6c0-2b1f-4285-8d4b-75ee78787346';

function fakePage(tokenAnswer) {
  const posts = [];
  const win = {};
  win.fetch = async (url, init) => {
    posts.push({
      url: String(url),
      body: String((init && init.body) || ''),
      redirect: init && init.redirect,
    });
    return { json: async () => tokenAnswer(new URLSearchParams(String(init.body))) };
  };
  class XHR {}
  XHR.prototype.open = function () {};
  XHR.prototype.send = function () {};
  win.XMLHttpRequest = XHR;
  const run = new Function(
    'window',
    'XMLHttpRequest',
    'URLSearchParams',
    'atob',
    `
    const fetch = (...a) => window.fetch(...a);
    ${PREAMBLE}
    return { getToken: __getToken };`
  );
  const api = run(win, XHR, URLSearchParams, (s) => Buffer.from(s, 'base64').toString('binary'));
  return { win, posts, api };
}

test('the hook keeps one sign-in per client and prefers the Teams web client', async () => {
  const { win, api } = fakePage((p) =>
    p.get('client_id') === WEB
      ? { access_token: 'aaa.e30.zzz', refresh_token: 'rt-web-2', expires_in: 3600 }
      : { error: 'invalid_grant' }
  );
  const auth = 'https://login.microsoftonline.com/tenant/oauth2/v2.0/token';
  // Teams posts token requests: the web client first, another client last.
  await win.fetch(auth, {
    body: new URLSearchParams({ client_id: WEB, refresh_token: 'rt-web', scope: 'x' }).toString(),
  });
  await win.fetch(auth, {
    body: new URLSearchParams({
      client_id: 'other-client',
      refresh_token: 'rt-other',
      scope: 'y',
    }).toString(),
  });
  is(Object.keys(win.__sliccTeamsAuthAll).sort(), [WEB, 'other-client'].sort());
  is(win.__sliccTeamsAuth.clientId, WEB, 'the web client wins over the last-seen one');
  is(await api.getToken('graph.microsoft.com'), 'aaa.e30.zzz');
  is(win.__sliccTeamsAuthAll[WEB].rt, 'rt-web-2', 'the rotated refresh token is kept');
});

test('__getToken falls through to another client when one is refused', async () => {
  const { win, posts, api } = fakePage((p) =>
    p.get('client_id') === 'second'
      ? { access_token: 'bbb.e30.zzz', expires_in: 3600 }
      : { error: 'invalid_grant' }
  );
  win.__sliccTeamsAuthAll = {
    first: { rt: 'r1', clientId: 'first', authority: 'https://a' },
    second: { rt: 'r2', clientId: 'second', authority: 'https://a' },
  };
  is(await api.getToken('substrate.office.com'), 'bbb.e30.zzz');
  ok(
    posts.every(
      (x) => new URLSearchParams(x.body).get('scope') === 'https://substrate.office.com/.default'
    )
  );
});

const TENANT = 'https://login.microsoftonline.com/tenant';
const signedIn = (win) => {
  win.__sliccTeamsAuthAll = {
    [WEB]: { rt: 'made-up-refresh-token', clientId: WEB, authority: TENANT },
    other: { rt: 'another-refresh-token', clientId: 'other', authority: TENANT },
  };
};

test('__getToken sends the refresh token with a fetch that does not follow a redirect', async () => {
  const { win, posts, api } = fakePage(() => ({ access_token: 'aaa.e30.zzz', expires_in: 3600 }));
  signedIn(win);
  is(await api.getToken('graph.microsoft.com'), 'aaa.e30.zzz');
  is(
    posts.map((p) => [p.url, p.redirect]),
    [[`${TENANT}/oauth2/v2.0/token`, 'manual']]
  );
});

test('a token request the page refuses ends the command, also where errors are not fatal', async () => {
  const { win } = fakePage(() => ({}));
  const posts = [];
  win.__sliccTeamsFetch = async (url) => {
    posts.push(url);
    throw new TypeError('Failed to fetch');
  };
  signedIn(win);
  const exit = exitStub();
  const scope = {
    AUTH_PREAMBLE: PREAMBLE,
    SKYPE_PREAMBLE: '',
    GRAPH_AUDIENCE: 'graph.microsoft.com',
    ensureTab: async () => ({ targetId: 'OWN' }),
    die: exit.die,
    browser: {
      evalAsync: async (_tab, source) =>
        new Function('window', 'XMLHttpRequest', 'fetch', `return ${source}`)(
          win,
          win.XMLHttpRequest,
          win.fetch
        ),
    },
  };
  const { apiGetSafe, skypeEval } = load(
    SOURCE,
    ['_runFetchEval', 'teamsFetch', 'apiGetSafe', 'skypeEval'],
    scope
  );
  for (const command of [
    () => apiGetSafe('https://graph.microsoft.com/v1.0/me'),
    () => skypeEval("return { token: await __getToken('api.spaces.skype.com') };"),
  ]) {
    posts.length = 0;
    let err;
    try {
      await command();
    } catch (e) {
      err = e;
    }
    is(err?.name, 'NodeExitError');
    is(posts, Array(2).fill(`${TENANT}/oauth2/v2.0/token`), 'every sign-in was tried');
    const said = exit.dies.at(-1);
    ok(
      said.includes(
        "https://login.microsoftonline.com can't be reached, or it answered with a redirect"
      ),
      said
    );
    ok(said.includes('no other host got the refresh token'), said);
    ok(!said.includes('made-up-refresh-token'));
  }
});

const TOKEN = { access_token: 'ccc.e30.zzz', expires_in: 3600 };
const REDIRECTED = { type: 'opaqueredirect', status: 0, json: async () => JSON.parse('') };
const byClient = (win, answers) => {
  const asked = [];
  win.__sliccTeamsFetch = async (_url, init) => {
    const id = new URLSearchParams(init.body).get('client_id');
    asked.push(id);
    if (answers[id] === 'down') throw new TypeError('Failed to fetch');
    return answers[id] === 'away' ? REDIRECTED : { json: async () => answers[id] };
  };
  return asked;
};
const settle = (promise) =>
  promise.then(
    (value) => ({ value }),
    (e) => ({ message: e.message, unreached: e.unreached })
  );

test('__getToken tries the next sign-in after a network error', async () => {
  const { win, api } = fakePage(() => ({}));
  signedIn(win);
  const asked = byClient(win, { [WEB]: 'down', other: TOKEN });
  is(await settle(api.getToken('graph.microsoft.com')), { value: TOKEN.access_token });
  is(asked, [WEB, 'other']);
});

test('__getToken reports a network error once no sign-in is left, whichever came first', async () => {
  const refused = { error: 'invalid_grant' };
  for (const answers of [
    { [WEB]: 'down', other: 'down' },
    { [WEB]: 'down', other: refused },
    { [WEB]: refused, other: 'down' },
  ]) {
    const { win, api } = fakePage(() => ({}));
    signedIn(win);
    const asked = byClient(win, answers);
    const r = await settle(api.getToken('graph.microsoft.com'));
    is([asked, r.unreached], [[WEB, 'other'], true]);
    ok(r.message.includes("https://login.microsoftonline.com can't be reached"), r.message);
  }
});

test('__getToken stops at a redirect, even with another sign-in left', async () => {
  const { win, api } = fakePage(() => ({}));
  signedIn(win);
  const asked = byClient(win, { [WEB]: 'away', other: TOKEN });
  const r = await settle(api.getToken('graph.microsoft.com'));
  is([asked, r.unreached], [[WEB], true]);
  ok(r.message.includes('https://login.microsoftonline.com answered with a redirect'), r.message);
  ok(r.message.includes('no other host got the refresh token'), r.message);
});

const SKYPE = /const SKYPE_PREAMBLE = `([\s\S]*?)\n`;/.exec(SOURCE)[1].replaceAll('\\\\', '\\');
const SKYPE_TOKEN = 'made-up-skype-token';
const CHATS = 'https://emea.ng.msg.example';

function chatService(respond) {
  const sent = [];
  const win = {
    __sliccTeamsHook: true,
    __sliccTeamsSkype: { st: SKYPE_TOKEN, gtms: { chatService: CHATS }, exp: Date.now() + 9e6 },
  };
  const page = {
    window: win,
    location: { href: 'https://teams.cloud.microsoft/' },
    fetch: async (url, init) => {
      sent.push([url, init.redirect, init.headers.Authentication]);
      return respond();
    },
  };
  const exit = exitStub();
  const { skypeEval } = load(SOURCE, ['skypeEval'], {
    AUTH_PREAMBLE: PREAMBLE,
    SKYPE_PREAMBLE: SKYPE,
    ensureTab: async () => ({ targetId: 'OWN' }),
    die: exit.die,
    browser: {
      evalAsync: async (_tab, source) =>
        new Function(...Object.keys(page), `return ${source}`)(...Object.values(page)),
    },
  });
  return { sent, dies: exit.dies, ask: () => skypeEval("return await __chatGet('/v1/me');") };
}
const ASKED = [[`${CHATS}/v1/me`, 'error', `skypetoken=${SKYPE_TOKEN}`]];

test('the chat service gets the Skype token with a fetch that fails at a redirect', async () => {
  const { sent, ask } = chatService(() => new Response('{"a":1}'));
  is(await ask(), { status: 200, ok: true, data: { a: 1 } });
  is(sent, ASKED);
});

test('a chat request the page refuses ends the command and says why', async () => {
  const { sent, dies, ask } = chatService(() => {
    throw new TypeError('Failed to fetch');
  });
  let err;
  try {
    await ask();
  } catch (e) {
    err = e;
  }
  is([err?.name, sent, dies.length], ['NodeExitError', ASKED, 1]);
  ok(dies[0].includes(`${CHATS} can't be reached, or it answered with a redirect`), dies[0]);
  ok(dies[0].includes('no other host got the Skype token'), dies[0]);
  ok(!dies[0].includes(SKYPE_TOKEN));
});

// ── copilot delivery ──────────────────────────────────────────────────────────

test('runPhraseCommand runs sh -c with the phrase only in the environment', async () => {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    calls.push({ cmd, args, env: opts.env });
    const handlers = {};
    setTimeout(() => handlers.close && handlers.close(0), 0);
    return {
      on: (ev, f) => {
        handlers[ev] = f;
      },
    };
  };
  const { runPhraseCommand } = load(SOURCE, ['runPhraseCommand', 'phraseEnv'], {
    require: (m) => (m === 'child_process' ? { spawn } : null),
    process: { env: { PATH: '/bin' } },
  });
  is(
    await runPhraseCommand('handle "$TEAMS_TEXT"', { author: 'A', text: "it's; rm -rf /", ts: 1 }),
    0
  );
  is(calls[0].cmd, 'sh');
  is(calls[0].args, ['-c', 'handle "$TEAMS_TEXT"'], 'the phrase is never spliced into the command');
  is(calls[0].env.TEAMS_TEXT, "it's; rm -rf /");
  is(calls[0].env.PATH, '/bin');
});

test('setCollectorWebhook points the in-page collector at the ntfy URL, and the collector posts to it', async () => {
  const page = {};
  const browser = { evalAsync: async (_t, js) => new Function('window', `return ${js};`)(page) };
  const { setCollectorWebhook } = load(SOURCE, ['setCollectorWebhook'], { browser });
  await setCollectorWebhook({}, 'https://ntfy.sliccy.ai/hook/abc');
  is(page.__sliccCapWebhook, 'https://ntfy.sliccy.ai/hook/abc');
  await setCollectorWebhook({}, '');
  is(page.__sliccCapWebhook, '');
  ok(
    /fetch\(window\.__sliccCapWebhook, \{ method: 'POST'/.test(SOURCE),
    'the collector POSTs each phrase to that URL'
  );
});
