import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json bin installs cosmos from its jsh script', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/cosmos');
  is(manifest.bin, { cosmos: 'scripts/cosmos.jsh' });
  is(manifest.private, true);
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
});

test('sliccy:browser comes from the @ai-ecoverse/sliccy-browser dependency', () => {
  const deps = pkg().dependencies;
  is(Object.keys(deps), ['@ai-ecoverse/sliccy-browser']);
  ok(/^\d+\.\d+\.\d+$/.test(deps['@ai-ecoverse/sliccy-browser']), 'pinned exactly');
  ok(read('scripts/cosmos.jsh').includes("require('sliccy:browser')"));
});

test('the bin target is a jsh script', () => {
  const target = pkg().bin.cosmos;
  ok(read(target).startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md drops the SLICC 6 command and script keys and documents the install', () => {
  const doc = read('SKILL.md');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(doc)[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(doc.includes('## Install (SLICC 7)'));
  ok(doc.includes('cd /opt/user && pnpm add'));
  ok(!/realm/i.test(doc), 'no SLICC 6 realm wording');
});
