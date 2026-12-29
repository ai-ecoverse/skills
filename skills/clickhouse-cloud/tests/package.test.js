import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));

test('package.json bin installs clickhouse-cloud from the shipped jsh script', () => {
  is(pkg.name, '@ai-ecoverse/clickhouse-cloud');
  is(pkg.bin, { 'clickhouse-cloud': 'scripts/clickhouse-cloud.jsh' });
  is(pkg.files, ['scripts', 'references', 'SKILL.md']);
  is(Object.keys(pkg.dependencies), ['@ai-ecoverse/sliccy-browser']);
  ok(read(pkg.bin['clickhouse-cloud']).startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md documents the install and nothing of SLICC 6', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes("cd /opt/user && pnpm add <this skill's folder>"));
  for (const text of [skill, read(pkg.bin['clickhouse-cloud']), read('references/endpoints.md')])
    ok(!/\/shared|\/workspace|playwright-cli|touch \/usr\/bin/.test(text));
});
