import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('package.json bin installs aem-edge-functions from the shipped jsh script', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/aem-edge-functions');
  is(manifest.bin, { 'aem-edge-functions': 'scripts/aem-edge-functions.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  is(Object.keys(manifest.dependencies), ['@ai-ecoverse/sliccy-browser']);
  ok(read('scripts/aem-edge-functions.jsh').startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md documents the package install', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
});

test('--help prints the usage and exits 0 without a tab or a request', async () => {
  for (const words of [['--help'], ['-h'], [], ['list', '--help']]) {
    const r = await run('scripts/aem-edge-functions.jsh', words, {
      modules: { 'sliccy:browser': {} },
    });
    is(r.exitCode, 0, r.stderr);
    ok(r.stdout.startsWith('aem-edge-functions - manage AEM Edge Functions'));
    is(r.stderr, '');
  }
});
