import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('package.json bin installs tiktok with the packages it requires', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/tiktok');
  is(manifest.bin, { tiktok: 'scripts/tiktok.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.license, 'Apache-2.0');
  is(Object.keys(manifest.dependencies), ['@ai-ecoverse/sliccy-browser', 'mediabunny']);
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read('scripts/tiktok.jsh').startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md documents the package install', () => {
  const skill = read('SKILL.md');
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('cd /opt/user && pnpm add'));
});

for (const words of [['-h'], ['post', 'video.mp4', '--help'], []]) {
  test(`tiktok ${words.join(' ')} prints the usage and exits 0 without a tab`, async () => {
    const r = await run('scripts/tiktok.jsh', words, {
      modules: { 'sliccy:browser': {}, 'sliccy:exec': {}, fs: {}, os: {}, crypto: {} },
    });
    is(r.exitCode, 0);
    ok(r.stdout.startsWith('TikTok web API client — drive TikTok from the command line.'));
    is(r.stderr, '');
  });
}
