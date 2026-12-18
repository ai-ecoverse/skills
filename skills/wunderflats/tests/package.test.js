import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json bin installs wunderflats from the shipped jsh script', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/wunderflats');
  is(manifest.bin, { wunderflats: 'scripts/wunderflats.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  is(Object.keys(manifest.dependencies), ['@ai-ecoverse/sliccy-browser']);
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read('scripts/wunderflats.jsh').startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md drops the SLICC 6 command and script keys and documents the install', () => {
  const skill = read('SKILL.md');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill)[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
});

test('wunderflats --help prints the usage and exits 0 without a tab', async () => {
  const r = await run('scripts/wunderflats.jsh', ['--help'], {
    modules: {
      'sliccy:browser': {
        findTab: async () => {
          throw new Error('help must not look for a tab');
        },
      },
    },
  });
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('wunderflats — landlord dashboard client'));
  ok(r.stdout.includes('wunderflats block-create [id] --from D --to D [--confirm]'));
  is(r.stderr, '');
});
