import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { KEY, PNG, posts, wavespeed } from './world.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const OUTPUT = 'https://cdn.example/out/1.png';
const task = (status, extra = {}) => ({
  'GET /predictions/t1/result': { data: { id: 't1', status, ...extra } },
});
const COMPLETED = {
  ...task('completed', { outputs: [OUTPUT] }),
  'POST /acme/paint': { data: { id: 't1' } },
  'GET /out/1.png': () => new Response(PNG),
};
const bytes = (fs, file) => Array.from(fs.files[file]);

test('upload sends the exact bytes as multipart, whatever the file is called', async () => {
  const file = "/home/tester/it's $1.png";
  const r = await wavespeed(['upload', file], {
    fs: nodeFs({ [file]: PNG }),
    routes: { 'POST /media/upload/binary': { code: 200, data: { download_url: OUTPUT } } },
  });
  is(r.exitCode, 0, r.stderr);
  is(r.stdout, `${OUTPUT}\n`);
  is(r.calls[0].auth, `Bearer ${KEY}`);
  const sent = r.calls[0].body.get('file');
  is(sent.name, "it's $1.png");
  is(Array.from(new Uint8Array(await sent.arrayBuffer())), Array.from(PNG));
  is(r.slicc.ran, []);
});

test('upload fails with exit 1 on a missing file or a refused upload, with --json too', async () => {
  const missing = await wavespeed(['upload', '/home/tester/no.png', '--json']);
  is(missing.exitCode, 1);
  is(missing.calls, []);
  const refused = await wavespeed(['upload', '/home/tester/a.png', '--json'], {
    fs: nodeFs({ '/home/tester/a.png': PNG }),
    routes: { 'POST /media/upload/binary': { code: 413, message: 'too large' } },
  });
  is(refused.exitCode, 1);
  is(refused.stdout, '');
  is(refused.stderr, 'wavespeed: upload failed: too large\n');
});

test('run without --confirm previews the resolved request and posts nothing', async () => {
  const fs = nodeFs({ '/home/tester/p.json': JSON.stringify({ prompt: 'Grüße — 日本' }) });
  const r = await wavespeed(
    [
      'run',
      'acme/paint',
      '--json-input',
      '/home/tester/p.json',
      '--input',
      'steps=28',
      '--input',
      'refs=a',
      '--json',
    ],
    { fs }
  );
  is(r.exitCode, 0, r.stderr);
  is(posts(r), []);
  const preview = JSON.parse(r.stdout);
  is([preview.preview, preview.submitted, preview.base_price], [true, false, 0.003]);
  is(preview.input, { prompt: 'Grüße — 日本', steps: 28, refs: ['a'] });
});

test('--dry-run wins over --confirm', async () => {
  const r = await wavespeed(['run', 'acme/paint', '--confirm', '--dry-run', '--json']);
  is(posts(r), []);
  is(JSON.parse(r.stdout).reason, '--dry-run');
});

test('run --wait --out saves the output, in --json mode too', async () => {
  const words = ['run', 'acme/paint', '--confirm', '--wait', '--out', '/home/tester/o.png'];
  const text = await wavespeed(words, { routes: COMPLETED });
  is(text.exitCode, 0, text.stderr);
  is(bytes(text.fs, '/home/tester/o.png'), Array.from(PNG));
  const r = await wavespeed([...words, '--json'], { routes: COMPLETED });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout).saved, '/home/tester/o.png');
  is(bytes(r.fs, '/home/tester/o.png'), Array.from(PNG));
});

test('an output that cannot be saved exits 1 and still prints its URL', async () => {
  const r = await wavespeed(
    ['run', 'acme/paint', '--confirm', '--wait', '--out', '/home/tester/o.png'],
    { routes: { ...COMPLETED, 'GET /out/1.png': () => new Response('', { status: 403 }) } }
  );
  is(r.exitCode, 1);
  ok(r.stdout.includes(OUTPUT), r.stdout);
  ok(r.stderr.includes('wavespeed get t1 --out'), r.stderr);
});

test('run says that --out needs --wait instead of dropping it silently', async () => {
  const r = await wavespeed(['run', 'acme/paint', '--confirm', '--out', '/home/tester/o.png'], {
    routes: COMPLETED,
  });
  is(r.exitCode, 0, r.stderr);
  ok(r.stderr.includes('ignoring --out: needs --wait'), r.stderr);
});

test('a bad --timeout stops before anything is submitted', async () => {
  for (const value of ['abc', '0']) {
    const r = await wavespeed(['run', 'acme/paint', '--confirm', '--wait', '--timeout', value], {
      routes: COMPLETED,
    });
    is(r.exitCode, 1);
    is(r.calls, []);
  }
});

test('a failed task exits 1 in run --wait --json and in get --json, with the JSON', async () => {
  const routes = { ...COMPLETED, ...task('failed', { error: 'NSFW' }) };
  const ran = await wavespeed(['run', 'acme/paint', '--confirm', '--wait', '--json'], { routes });
  is(ran.exitCode, 1);
  is(JSON.parse(ran.stdout).status, 'failed');
  const got = await wavespeed(['get', 't1', '--json'], { routes });
  is(got.exitCode, 1);
  is(JSON.parse(got.stdout).data.error, 'NSFW');
});

test('get saves to a private temporary folder, or to --out with --json', async () => {
  const temp = await wavespeed(['get', 't1'], { routes: COMPLETED });
  is(temp.exitCode, 0, temp.stderr);
  is(temp.stdout, 'Saved /tmp/wavespeed-000001/output-0.png\n');
  is(bytes(temp.fs, '/tmp/wavespeed-000001/output-0.png'), Array.from(PNG));
  const r = await wavespeed(['get', 't1', '--out', '/home/tester/g.png', '--json'], {
    routes: COMPLETED,
  });
  const body = JSON.parse(r.stdout);
  is([body.selected, body.saved], [OUTPUT, '/home/tester/g.png']);
  is(bytes(r.fs, '/home/tester/g.png'), Array.from(PNG));
  const plain = await wavespeed(['get', 't1', '--json'], { routes: COMPLETED });
  is(plain.fs.files, {});
  ok(!('saved' in JSON.parse(plain.stdout)));
});

test('an API error ends the command once with exit 1', async () => {
  const r = await wavespeed(['status', 't1', '--json'], {
    routes: { 'GET /predictions/t1/result': [401, { message: 'bad key' }] },
  });
  is(r.exitCode, 1);
  is(r.stdout, '');
  is(r.stderr.split('bad key').length, 2, r.stderr);
});

test('package.json bin installs wavespeed from the shipped jsh script', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/wavespeed');
  is(manifest.bin, { wavespeed: 'scripts/wavespeed.jsh' });
  is(manifest.files, ['scripts', 'SKILL.md']);
  ok(read('scripts/wavespeed.jsh').startsWith('#!/usr/bin/env jsh\n'));
  const skill = read('SKILL.md');
  ok(skill.includes('cd /opt/user && pnpm add'));
  ok(!/\bcurl\b|\/workspace|\/shared/.test(skill), 'no SLICC 6 recipes');
});

test('wavespeed --help prints the usage and exits 0 without a key', async () => {
  const r = await wavespeed(['--help'], { env: {} });
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('wavespeed — WaveSpeed AI API client'));
  is(r.stderr, '');
  is(r.fs.ops, []);
});
