import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const COMMANDS = {
  'check-ai-patterns': 'check-ai-patterns — AI pattern checker',
  'check-ai-words': 'check-ai-words — detect overused AI vocabulary',
  'check-llm-cliches': 'Usage: check-llm-cliches <file>',
  pangram: 'Usage: pangram <file|->',
};

test('package.json bin installs the four commands from the shipped jsh scripts', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/ai-writing-detector');
  is(
    manifest.bin,
    Object.fromEntries(Object.keys(COMMANDS).map((name) => [name, `scripts/${name}.jsh`]))
  );
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
});

test('SKILL.md documents the package install', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
});

for (const [name, usage] of Object.entries(COMMANDS)) {
  test(`${name} starts with the jsh hashbang, and --help and -h print the usage`, async () => {
    ok(read(`scripts/${name}.jsh`).startsWith('#!/usr/bin/env jsh\n'));
    for (const flag of ['--help', '-h']) {
      const r = await run(`scripts/${name}.jsh`, [flag], { modules: { 'sliccy:skill': {} } });
      is(r.exitCode, 0, r.stderr);
      ok(r.stdout.startsWith(usage), r.stdout.slice(0, 80));
      is(r.stderr, '');
    }
  });
}
