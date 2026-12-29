import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { slicc } from './slicc.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('package.json bin installs speck from the shipped jsh script', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/speck');
  is(manifest.bin, { speck: 'speck.jsh' });
  is(manifest.files, ['speck.jsh', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  is(Object.keys(manifest.dependencies), ['@ai-ecoverse/sliccy-browser']);
  ok(read('speck.jsh').startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md documents the package install and no SLICC 6 command', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
  for (const gone of ['scoop_scoop', 'feed_scoop', 'webhook create', '/shared/', 'service worker'])
    ok(!skill.includes(gone), gone);
});

test('--help prints the usage and exits 0 for every command', async () => {
  const world = slicc();
  for (const words of [['--help'], ['-h'], ['help'], ['collect', '--help'], ['remove', '-h']]) {
    const r = await world.speck(...words);
    is([r.exitCode, r.stderr], [0, ''], words.join(' '));
    ok(r.stdout.startsWith('speck — element annotation layer for local HTML pages\n'));
  }
});
