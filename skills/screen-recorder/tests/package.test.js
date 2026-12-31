import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('package.json bin installs screen-recorder from the shipped jsh script', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/screen-recorder');
  is(manifest.bin, { 'screen-recorder': 'scripts/screen-recorder.jsh' });
  is(manifest.files, ['scripts', 'SKILL.md']);
  ok(read('scripts/screen-recorder.jsh').startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md documents the package and nothing of SLICC 6', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('cd /opt/user && pnpm add'));
  is(/sprinkle|\/workspace|\/shared|SLICC 6/.test(skill), false);
});
