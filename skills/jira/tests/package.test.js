import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json bin installs jira from the shipped jsh script', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/jira');
  is(manifest.bin, { jira: 'jira.jsh' });
  is(manifest.files, ['jira.jsh', 'lib', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  is(Object.keys(manifest.dependencies), ['@ai-ecoverse/sliccy-browser']);
  ok(/^\d+\.\d+\.\d+$/.test(manifest.dependencies['@ai-ecoverse/sliccy-browser']));
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read(pkg().bin.jira).startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md documents the SLICC 7 install', () => {
  const skill = read('SKILL.md');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill)[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
});

test('jira --help through the bin target exits 0 and loads lib/field-values.js', async () => {
  const r = await run(pkg().bin.jira, ['--help'], {
    modules: { 'sliccy:browser': { findTab: async () => null } },
  });
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.startsWith('Jira CLI — interact with Jira via the browser SSO session.'));
  is(r.stderr, '');
});
