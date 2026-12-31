import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('help prints the usage and exits 0 for every way to ask', async () => {
  for (const words of [['validate', '-h'], ['render', '--help'], ['help'], []]) {
    const r = await run('scripts/remotion.jsh', words);
    is(r.exitCode, 0, r.stderr);
    ok(r.stdout.startsWith('remotion -- EDL tooling for the interview-clipping pipeline'));
    is(r.stderr, '');
  }
});

test('the package installs one command and needs only mediabunny', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.bin, { remotion: 'scripts/remotion.jsh' });
  is(Object.keys(manifest.dependencies), ['mediabunny']);
});

test('nothing calls a command SLICC 7 does not have', () => {
  const shipped = ['remotion.jsh', 'media.js', 'render.js'].map((name) => read(`scripts/${name}`));
  is(
    shipped.filter((text) => /ffmpeg |'serve'|'host'|sliccy:exec'\)\.exec/.test(text)),
    []
  );
});
