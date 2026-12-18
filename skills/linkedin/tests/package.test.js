import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { runHelp } from './help.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json bin installs linkedin from a shipped jsh script', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/linkedin');
  is(manifest.bin, { linkedin: 'scripts/linkedin.jsh' });
  is(manifest.private, true);
  is(manifest.files, ['scripts', 'brand', 'references', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
});

test('sliccy:browser comes from the @ai-ecoverse/sliccy-browser dependency', () => {
  const deps = pkg().dependencies;
  is(Object.keys(deps), ['@ai-ecoverse/sliccy-browser']);
  ok(/^\d+\.\d+\.\d+$/.test(deps['@ai-ecoverse/sliccy-browser']), 'pinned exactly');
  ok(read('scripts/linkedin.jsh').includes("require('sliccy:browser')"));
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read(pkg().bin.linkedin).startsWith('#!/usr/bin/env jsh\n'));
});

test('the installed command answers --help and exits 0 without touching the browser', async () => {
  const r = await runHelp(pkg().bin.linkedin, ['--help'], { denyFs: true });
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('Usage: linkedin <command> [args] [--flags]\n'));
  ok(r.stdout.includes('  watch-poll '));
  ok(!r.stdout.includes('/shared/'));
  ok(!r.stdout.includes('--scoop'));
  is(r.stderr, '');
});

test('SKILL.md documents the package install and drops the SLICC 6 wording', () => {
  const md = read('SKILL.md');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(md)[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(md.includes('## Install (SLICC 7)'));
  ok(md.includes("cd /opt/user && pnpm add <this skill's folder>"));
  ok(!md.includes('/shared/'), 'no /shared paths');
  ok(!md.includes('--scoop'), 'no --scoop');
  ok(!md.includes('registers it as the bare command'));
});
