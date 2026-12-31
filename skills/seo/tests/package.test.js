import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { runHelp } from './help.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json bin installs search-console from a shipped jsh script', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/seo');
  is(manifest.bin, { 'search-console': 'scripts/search-console.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(Object.keys(manifest.dependencies), ['@ai-ecoverse/sliccy-browser']);
  is(manifest.license, 'Apache-2.0');
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read(pkg().bin['search-console']).startsWith('#!/usr/bin/env jsh\n'));
});

test('the installed command answers --help and exits 0 without touching the browser', async () => {
  const r = await runHelp(pkg().bin['search-console'], ['--help'], { denyFs: true });
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('search-console — read Google Search Console performance data'));
  ok(r.stdout.includes('search-console verify      [--property P]'));
  is(r.stderr, '');
});

test('a subcommand --help prints that command’s help', async () => {
  const r = await runHelp(pkg().bin['search-console'], ['pages', '--help'], { denyFs: true });
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('search-console pages — per-page performance table.'));
  is(r.stderr, '');
});

test('SKILL.md drops the SLICC 6 command and script keys and documents the package install', () => {
  const md = read('SKILL.md');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(md)[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(md.includes('## Install (SLICC 7)'));
  ok(md.includes("cd /opt/user && pnpm add <this skill's folder>"));
});

test('the docs do not point at oauth-token, which SLICC 7 does not have', () => {
  for (const doc of ['SKILL.md', 'references/data-format.md']) {
    ok(!read(doc).includes('oauth-token'), doc);
  }
});
