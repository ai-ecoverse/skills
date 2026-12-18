import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test, { is, ok } from 'tst';
import { mockFetch, runJsh } from './jsh-runtime.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json bin installs search from the shipped jsh script', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/search');
  is(manifest.bin, { search: 'scripts/search.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  is(manifest.dependencies, undefined, 'only jsh built-ins: sliccy:cli and sliccy:color');
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read(pkg().bin.search).startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md documents the SLICC 7 install and drops the SLICC 6 notes', () => {
  const skill = read('SKILL.md');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill)[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
  ok(!skill.includes('SLICC 6'));
  ok(!skill.includes('/shared/'), 'SLICC 7 has no /shared');
});

test('search --help through the bin target exits 0', async () => {
  const file = fileURLToPath(new URL(`../${pkg().bin.search}`, import.meta.url));
  const r = await runJsh(
    file,
    ['--help'],
    {},
    mockFetch(() => {
      throw new Error('help must not fetch');
    })
  );
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('search — multi-provider web search'));
  is(r.stderr, '');
});
