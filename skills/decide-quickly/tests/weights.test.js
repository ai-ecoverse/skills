import fs from 'node:fs';
import test, { is, ok } from 'tst';
import { host, withWorld } from './world.js';

const BASE = 'https://huggingface.co/org/repo/resolve/main/b1';
const MANIFEST = JSON.stringify({ file: 'r-1/model.onnx', bytes: 5 });
const filesOf = (manifest) => [{ path: manifest.file, bytes: manifest.bytes }, { path: 'head' }];
const ask = (extra) =>
  host.weights({ repo: 'org/repo', bundle: 'b1', filesOf, say() {}, ...extra });
const hub = {
  [`${BASE}/manifest.json`]: { status: 307, location: '/cache/manifest' },
  'https://huggingface.co/cache/manifest': MANIFEST,
  [`${BASE}/r-1/model.onnx`]: { status: 302, location: 'https://cdn.example/x' },
  'https://cdn.example/x': '12345',
  [`${BASE}/head`]: 'h',
};

test('weights land in the cache folder, through redirects that fetch leaves to the caller', async () => {
  await withWorld({ hub }, async (world) => {
    const { dir, manifest } = await ask();
    is(dir, world.cache('b1'));
    is(manifest, JSON.parse(MANIFEST));
    is(fs.readFileSync(world.cache('b1', 'r-1', 'model.onnx'), 'utf8'), '12345');
    is(fs.readdirSync(world.cache('b1')).sort(), ['head', 'manifest.json', 'r-1']);
    const before = world.requests.length;
    await ask();
    is(world.requests.length, before, 'a complete bundle needs no request');
  });
});

test('only missing or short files are fetched again', async () => {
  await withWorld({ hub }, async (world) => {
    await ask();
    fs.writeFileSync(world.cache('b1', 'r-1', 'model.onnx'), '12');
    world.requests.length = 0;
    await ask();
    is(world.requests, [`${BASE}/r-1/model.onnx`, 'https://cdn.example/x']);
  });
});

test('a file of the wrong size and an HTTP error fail and leave no partial file', async () => {
  for (const [answer, message] of [
    ['1234567', 'expected 5 bytes, received 7'],
    [{ status: 503 }, 'cdn.example answered HTTP 503'],
  ]) {
    await withWorld({ hub: { ...hub, 'https://cdn.example/x': answer } }, async (world) => {
      const err = await ask().catch((e) => e);
      ok(err instanceof Error && err.message.includes(message), String(err));
      ok(!fs.existsSync(world.cache('b1', 'r-1', 'model.onnx')));
    });
  }
});

test('progress counts what every parallel download received', async () => {
  const big = 'x'.repeat(4e7);
  const many = ['a', 'b', 'c', 'd', 'e', 'f'];
  const files = many.map((path) => ({ path, bytes: big.length }));
  const served = Object.fromEntries(many.map((name) => [`${BASE}/${name}`, big]));
  const { writeFile } = fs.promises;
  await withWorld({ hub: { [`${BASE}/manifest.json`]: '{}', ...served } }, async () => {
    const said = [];
    fs.promises.writeFile = (file, data) => writeFile(file, data.subarray(0, 1000));
    try {
      await ask({ filesOf: () => files, say: (text) => said.push(text) });
    } finally {
      fs.promises.writeFile = writeFile;
    }
    is(said.length, 3);
    ok(said[0].startsWith('downloading 6 file(s) of b1 (240.0 MB)'), said[0]);
    is(said.slice(1), ['120.0 MB of 240.0 MB', '240.0 MB of 240.0 MB']);
  });
});

test('--from is read in place and must hold a manifest', async () => {
  await withWorld({}, async (world) => {
    world.file('mine/manifest.json', MANIFEST);
    is((await ask({ from: `${world.dir}/mine` })).dir, `${world.dir}/mine`);
    is(world.requests, []);
    const err = await ask({ from: world.dir }).catch((e) => e);
    is(err.message, `no manifest.json in ${world.dir}`);
  });
});

test('readSync returns exactly the bytes asked for, and fewer at the end of a file', async () => {
  await withWorld({}, async (world) => {
    world.file('w/data', '0123456789');
    const read = host.readSync(`${world.dir}/w`);
    const text = (...range) => new TextDecoder().decode(read('data', ...range));
    is([text(2, 3), text(0, 10), text(8, 5)], ['234', '0123456789', '89']);
  });
});

test('readArg takes a file, or all of stdin, and never waits on a terminal', async () => {
  await withWorld({ stdin: 'piped' }, async (world) => {
    is(await host.readArg(world.file('a.txt', 'text')), 'text');
    is([await host.readArg('-'), await host.readArg(undefined)], ['piped', 'piped']);
  });
  await withWorld({}, async () => is(await host.readArg('-'), ''));
});

test('switches never swallow a word, and unknown or empty options are refused', () => {
  const parse = (...argv) => host.parseArgs(argv, ['state'], ['json']);
  is(parse('ask', '--json', 'a:noul:b', '--state', '-', '--', '--x'), {
    flags: { json: true, state: '-' },
    positional: ['ask', 'a:noul:b', '--x'],
  });
  for (const argv of [['--nope'], ['--state'], ['--state='], ['--json=1'], ['-x']]) {
    let err = null;
    try {
      parse(...argv);
    } catch (e) {
      err = e;
    }
    ok(err, argv[0]);
  }
});
