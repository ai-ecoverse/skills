import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { runHelp } from './help.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json bin installs icloud from a shipped jsh script', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/icloud');
  is(manifest.bin, { icloud: 'scripts/icloud.jsh' });
  is(manifest.private, true);
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
});

test('sliccy:browser comes from the @ai-ecoverse/sliccy-browser dependency', () => {
  const deps = pkg().dependencies;
  is(Object.keys(deps), ['@ai-ecoverse/sliccy-browser']);
  ok(/^\d+\.\d+\.\d+$/.test(deps['@ai-ecoverse/sliccy-browser']), 'pinned exactly');
  ok(read('scripts/icloud.jsh').includes("require('sliccy:browser')"));
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read(pkg().bin.icloud).startsWith('#!/usr/bin/env jsh\n'));
});

test('the installed command answers --help and exits 0 without touching the browser', async () => {
  const r = await runHelp(pkg().bin.icloud, ['--help'], { denyFs: true });
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('icloud — iCloud Calendar & Notes CLI for SLICC\n'));
  ok(r.stdout.includes('icloud calendar create --from-json [FILE] --calendar "..."'));
  is(r.stderr, '');
});

test('SKILL.md documents the package install and drops the SLICC 6 wording', () => {
  const md = read('SKILL.md');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(md)[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(md.includes('## Install (SLICC 7)'));
  ok(md.includes("cd /opt/user && pnpm add <this skill's folder>"));
  ok(!md.includes('playwright-cli'), 'no playwright-cli shell-out wording');
});
