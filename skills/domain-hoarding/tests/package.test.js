import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('package.json bin installs domain-hoarding with its modules and TLD snapshot', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/domain-hoarding');
  is(manifest.bin, { 'domain-hoarding': 'scripts/domain-hoarding.jsh' });
  is(manifest.files, ['scripts', 'references', 'assets', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  is(manifest.dependencies, undefined);
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read('scripts/domain-hoarding.jsh').startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md documents the package install', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
});
