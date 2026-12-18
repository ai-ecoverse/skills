import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

const TOKEN = 'tok-1234567890abcdef';

const modules = (config = { token: TOKEN, token_source: 'api-token' }) => ({
  'sliccy:skill': {
    config: async (patch) => {
      if (patch) Object.assign(config, patch);
      return config;
    },
  },
  'sliccy:browser': { findTab: async () => null },
});

const reply = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

const USER = { login: 'me@example.com', id: 'U1', name: 'Me', role: 'user', customer_id: 'C1' };

test('package.json installs fastly and fastly-ext from shipped jsh scripts', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/fastly');
  is(manifest.bin, { fastly: 'scripts/fastly.jsh', 'fastly-ext': 'scripts/fastly-ext.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.private, true);
  is(Object.keys(manifest.dependencies), ['@ai-ecoverse/sliccy-browser']);
});

test('every bin target starts with the jsh hashbang', () => {
  for (const target of Object.values(pkg().bin)) {
    ok(read(target).startsWith('#!/usr/bin/env jsh\n'), target);
  }
});

test('SKILL.md drops the SLICC 6 command and script keys', () => {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(read('SKILL.md'))[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(read('SKILL.md').includes('## Install (SLICC 7)'));
});

test('fastly --help prints usage and exits 0', async () => {
  const r = await run(pkg().bin.fastly, ['--help'], { modules: modules() });
  is(r.exitCode, 0);
  ok(r.stdout.includes('fastly-ext billing --help'), r.stdout);
  is(r.stderr, '');
});

test('fastly-ext --help prints usage and exits 0', async () => {
  const r = await run(pkg().bin['fastly-ext'], ['--help']);
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('fastly-ext — SLICC-only extensions to the fastly skill.'), r.stdout);
  is(r.stderr, '');
});

test('a die inside dispatch is reported once, with its own exit code', async () => {
  const r = await run(pkg().bin.fastly, ['billing'], { modules: modules() });
  is(r.exitCode, 1);
  is(
    r.stderr,
    'The upstream Fastly CLI has no billing command group, so billing lives in a separate binary.\n' +
      '  Try: fastly-ext billing invoices | invoice <id> | mtd | forecast | summary\n'
  );
});

test('whoami still prints the user when /tokens/self fails to fetch', async () => {
  const fetch = async (url) => {
    if (url.endsWith('/current_user')) return reply(200, USER);
    throw new Error('network down');
  };
  const r = await run(pkg().bin.fastly, ['whoami'], { modules: modules(), fetch });
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.includes('me@example.com'), r.stdout);
});

test('whoami ends at the first rejected request, without printing the user', async () => {
  const fetch = async (url) => {
    if (url.endsWith('/current_user')) return reply(200, USER);
    return reply(401, { msg: 'Provided credentials are missing or invalid' });
  };
  const r = await run(pkg().bin.fastly, ['whoami'], { modules: modules(), fetch });
  is(r.exitCode, 1);
  ok(
    r.stderr.startsWith(
      'Fastly rejected the token (401): Provided credentials are missing or invalid\n'
    ),
    r.stderr
  );
  is(r.stdout, '');
});

test('auth status reports a token as rejected when /tokens/self fails to fetch', async () => {
  const fetch = async () => {
    throw new Error('network down');
  };
  const r = await run(pkg().bin.fastly, ['auth', 'status'], { modules: modules(), fetch });
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.includes('● rejected'), r.stdout);
});

test('fastly-ext reports a failed fastly api call once, without the child prefix', async () => {
  const calls = [];
  const exec = {
    spawn: async (argv) => {
      calls.push(argv);
      return { exitCode: 1, stdout: '', stderr: 'fastly: Not authenticated.\n' };
    },
  };
  const r = await run(pkg().bin['fastly-ext'], ['billing', 'invoices'], {
    modules: { 'sliccy:exec': exec },
  });
  is(r.exitCode, 1);
  is(r.stderr, 'Not authenticated.\n');
  is(calls.length, 1);
  is(calls[0].slice(0, 2), ['fastly', 'api']);
});
