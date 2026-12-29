import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('package.json bin installs gmaps from the shipped jsh script', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/gmaps');
  is(manifest.bin, { gmaps: 'scripts/gmaps.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  is(manifest.dependencies, undefined);
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read('scripts/gmaps.jsh').startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md documents the package install', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
});

test('gmaps --help prints the usage, exits 0 and asks Google nothing', async () => {
  const r = await run('scripts/gmaps.jsh', ['--help']);
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('gmaps — Google Maps directions'));
  ok(r.stdout.includes('gmaps link  <from> <to> [--mode m] [--json]'));
  is(r.stderr, '');
});
