import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json bin installs garmin from the shipped jsh script', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/garmin');
  is(manifest.bin, { garmin: 'scripts/garmin.jsh' });
  is(manifest.files, ['scripts', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  is(manifest.dependencies, undefined);
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read(pkg().bin.garmin).startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md documents the SLICC 7 install and jerk sign-in', () => {
  const skill = read('SKILL.md');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill)[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
  ok(skill.includes('jerk garmin create'));
  ok(!skill.includes('oauth-token'), 'no SLICC 6 oauth-token wording');
  ok(!skill.includes('skill config'), 'tokens are no longer kept in skill config');
});

test('garmin --help through the bin target exits 0', async () => {
  const r = await run(pkg().bin.garmin, ['--help'], {
    modules: { 'sliccy:skill': {}, 'sliccy:http': {}, 'sliccy:exec': {}, 'sliccy:fmt': {} },
  });
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('\ngarmin — Garmin Connect CLI'));
});
