import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('package.json bin installs da-live from the shipped jsh script', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/da-live');
  is(manifest.bin, { 'da-live': 'scripts/da-live.jsh' });
  is(manifest.files, ['scripts', 'SKILL.md']);
  is(Object.keys(manifest.dependencies), ['@ai-ecoverse/sliccy-browser']);
  ok(read('scripts/da-live.jsh').startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md documents the package and no mount', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('cd /opt/user && pnpm add'));
  is(/\/mnt\/|da:\/\/|VFS/.test(skill), false);
});
