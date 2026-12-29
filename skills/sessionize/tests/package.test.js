import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('package.json bin installs sessionize from the shipped jsh script', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/sessionize');
  is(manifest.bin, { sessionize: 'scripts/sessionize.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  is(Object.keys(manifest.dependencies), ['@ai-ecoverse/sliccy-browser']);
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read('scripts/sessionize.jsh').startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md documents the package install', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
});

for (const words of [['--help'], ['-h'], ['archive', '0f2c', '-h']]) {
  test(`sessionize ${words.join(' ')} prints the usage and exits 0 without a tab`, async () => {
    const r = await run('scripts/sessionize.jsh', words, {
      modules: { 'sliccy:browser': {}, fs: {} },
    });
    is(r.exitCode, 0);
    ok(r.stdout.startsWith('Sessionize CFP / speaker client'));
    is(r.stderr, '');
  });
}
