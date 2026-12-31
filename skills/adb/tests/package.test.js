import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('package.json bin installs adb from the shipped jsh script', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/adb');
  is(manifest.bin, { adb: 'scripts/adb.jsh' });
  is(manifest.files, ['scripts', 'assets', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  ok(read('scripts/adb.jsh').startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md documents the package install and nothing of SLICC 6', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('cd /opt/user && pnpm add'));
  is(/sliccy:usb|\/workspace|\/shared|sprinkle/.test(skill), false);
});
