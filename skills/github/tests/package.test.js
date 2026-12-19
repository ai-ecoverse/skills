import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

test('package.json bin installs gh from the shipped jsh script', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/github');
  is(manifest.bin, { gh: 'scripts/gh.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  is(manifest.dependencies, undefined, 'gh needs only jsh built-ins');
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read(pkg().bin.gh).startsWith('#!/usr/bin/env jsh\n'));
});

test('the modules gh requires next to it ship in scripts/', () => {
  const source = read('scripts/gh.jsh');
  const local = [...source.matchAll(/require\('\.\/([^']+)'\)/g)].map((m) => m[1]).sort();
  is(local, ['assign-field.js', 'pr-edit.js', 'pr-watch-filter.js', 'pr-watch-ntfy.js']);
  for (const name of local) ok(read(`scripts/${name}`).length > 0, name);
});

test('SKILL.md documents the SLICC 7 install and sign-in', () => {
  const skill = read('SKILL.md');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill)[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
  ok(skill.includes('jerk github create'));
});

test('no SLICC 6 commands or fs dialect are left in the docs', () => {
  for (const doc of ['SKILL.md', 'references/gotchas.md', 'references/webhook-pr-monitoring.md']) {
    const text = read(doc);
    ok(!text.includes('oauth-token'), `${doc}: SLICC 7 signs in with jerk`);
    ok(!text.includes('readFileBinary'), `${doc}: SLICC 6 fs dialect`);
    ok(!text.includes('/workspace/'), `${doc}: SLICC 6 path`);
  }
});
