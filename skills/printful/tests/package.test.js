import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json bin installs printful from the shipped jsh script', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/printful');
  is(manifest.bin, { printful: 'scripts/printful.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  is(Object.keys(manifest.dependencies), ['@ai-ecoverse/sliccy-browser']);
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read('scripts/printful.jsh').startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md drops the SLICC 6 command and script keys and documents the install', () => {
  const skill = read('SKILL.md');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill)[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
});

test('printful --help prints the usage and exits 0 without a token', async () => {
  const r = await run('scripts/printful.jsh', ['--help'], {
    modules: {
      'sliccy:skill': {
        config: async () => {
          throw new Error('help must not read the config');
        },
      },
      'sliccy:browser': {},
      'sliccy:exec': {},
      fs: nodeFs(),
    },
  });
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('printful — Printful REST API (print-on-demand)'));
  ok(r.stdout.includes('printful order confirm <id> --confirm     CHARGES the account'));
  is(r.stderr, '');
});
