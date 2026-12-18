import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { runHelp } from './help.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json bin installs immobilienscout24 from a shipped jsh script', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/immobilienscout24');
  is(manifest.bin, { immobilienscout24: 'scripts/immobilienscout24.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(Object.keys(manifest.dependencies), ['@ai-ecoverse/sliccy-browser']);
  is(manifest.license, 'Apache-2.0');
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read(pkg().bin.immobilienscout24).startsWith('#!/usr/bin/env jsh\n'));
});

test('the installed command answers --help and exits 0 without touching the browser', async () => {
  const r = await runHelp(pkg().bin.immobilienscout24, ['--help'], { denyFs: true });
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('immobilienscout24'));
  ok(r.stdout.includes('--confirm           REQUIRED to actually POST the message.'));
  ok(!r.stdout.includes('stdin is not readable'));
  is(r.stderr, '');
});

test('SKILL.md drops the SLICC 6 command and script keys and documents the package install', () => {
  const md = read('SKILL.md');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(md)[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(md.includes('## Install (SLICC 7)'));
  ok(md.includes("cd /opt/user && pnpm add <this skill's folder>"));
  ok(!md.includes('stdin is not readable'));
});
