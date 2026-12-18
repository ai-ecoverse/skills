import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { shell, signal } from './fixtures.js';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));
const noTab = {
  findTab: async () => {
    throw new Error('help must not look for a tab');
  },
};

test('package.json bin installs signal and signal-debug from the shipped jsh scripts', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/signal');
  is(manifest.bin, { signal: 'scripts/signal.jsh', 'signal-debug': 'scripts/signal-debug.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  is(Object.keys(manifest.dependencies), ['@ai-ecoverse/sliccy-browser']);
});

test('both bin targets start with the jsh hashbang', () => {
  ok(read('scripts/signal.jsh').startsWith('#!/usr/bin/env jsh\n'));
  ok(read('scripts/signal-debug.jsh').startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md documents the SLICC 7 install and nothing of SLICC 6', () => {
  const skill = read('SKILL.md');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill)[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
  for (const gone of [
    '/shared',
    'scoop_mute',
    'crontask',
    'tray remote',
    '/workspace/skills',
    '--scoop',
    'curl',
  ]) {
    ok(!skill.includes(gone), `SKILL.md still mentions ${gone}`);
  }
});

test('signal --help prints the usage and exits 0 without a tab', async () => {
  const sh = shell();
  const r = await signal(['--help'], { app: { browser: noTab }, sh });
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('signal — Signal Desktop CLI'));
  ok(r.stdout.includes('signal watch <name|id> [--every=<minutes>] [--force] [--json]'));
  is(r.stderr, '');
  is(sh.calls, []);
});

test('signal-debug --help prints the usage and exits 0 without a tab', async () => {
  const r = await run('scripts/signal-debug.jsh', ['--help'], {
    modules: { 'sliccy:browser': noTab },
  });
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('signal-debug — probe the live Signal Desktop DOM'));
  is(r.stderr, '');
});

test('signal-debug probes the Signal tab it finds', async () => {
  const tab = { targetId: 'SIG-1', url: 'file:///x/Signal.app/background.html', title: 'Signal' };
  const browser = {
    findTab: async () => tab,
    evalAsync: async (target) => {
      is(target, tab);
      return JSON.stringify({ title: 'Signal', rows: 12, messages: 30, composer: true });
    },
  };
  const r = await run('scripts/signal-debug.jsh', [], { modules: { 'sliccy:browser': browser } });
  is(r.exitCode, 0, r.stderr);
  is(
    r.stdout,
    'tab   SIG-1\nurl   file:///x/Signal.app/background.html\ntitle Signal\nrows     12\nmessages 30\ncomposer yes\n'
  );
});

test('signal-debug without a Signal tab dies', async () => {
  const r = await run('scripts/signal-debug.jsh', [], {
    modules: { 'sliccy:browser': { findTab: async () => null } },
  });
  is(r.exitCode, 1);
  ok(r.stderr.startsWith('signal-debug: No Signal Desktop tab found.'));
});
