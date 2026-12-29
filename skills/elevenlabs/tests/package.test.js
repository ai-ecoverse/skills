import { readdirSync, readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const refuse = (what) => () => {
  throw new Error(`help must not use ${what}`);
};

test('package.json bin installs the three commands from the shipped scripts', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/elevenlabs');
  is(manifest.bin, {
    eleven: 'scripts/eleven.jsh',
    'say-11': 'scripts/say-11.jsh',
    'hear-11': 'scripts/hear-11.jsh',
  });
  is(manifest.files, ['scripts', 'SKILL.md']);
  for (const target of Object.values(manifest.bin)) {
    ok(read(target).startsWith('#!/usr/bin/env jsh\n'), target);
  }
  const scripts = readdirSync(new URL('../scripts/', import.meta.url));
  is(
    scripts.filter((name) => name.endsWith('.jsh')).sort(),
    ['eleven.jsh', 'hear-11.jsh', 'say-11.jsh'],
    'the shared library is not a command'
  );
});

test('SKILL.md documents the install', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
});

for (const [script, words, usage] of [
  ['scripts/eleven.jsh', ['--help'], 'eleven — ElevenLabs API'],
  ['scripts/eleven.jsh', ['tts', '-h'], 'eleven — ElevenLabs API'],
  ['scripts/hear-11.jsh', ['--help'], 'hear-11 — transcribe audio with ElevenLabs Scribe'],
  ['scripts/hear-11.jsh', ['-h'], 'hear-11 — transcribe audio with ElevenLabs Scribe'],
  ['scripts/say-11.jsh', ['--help'], 'say-11 — speak text with ElevenLabs (drop-in for `say`)'],
  ['scripts/say-11.jsh', ['-h'], 'say-11 — speak text with ElevenLabs (drop-in for `say`)'],
]) {
  test(`${script} ${words.join(' ')} prints usage and exits 0 without a key`, async () => {
    const r = await run(script, words, {
      modules: {
        'sliccy:skill': { config: refuse('skill.config') },
        'sliccy:exec': { spawn: refuse('exec') },
        fs: { existsSync: refuse('fs'), promises: {} },
      },
    });
    is(r.exitCode, 0);
    ok(r.stdout.startsWith(usage), r.stdout);
    is(r.stderr, '');
  });
}
