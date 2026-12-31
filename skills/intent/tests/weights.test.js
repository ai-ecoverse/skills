import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';
import * as intentMod from '../scripts/intent.js';
import * as hostMod from '../scripts/kev/host.js';
import * as kevMod from '../scripts/kev/kev-runtime.js';
import { withHome } from './engine.js';

const lib = intentMod.default || intentMod;
const host = hostMod.default || hostMod;
const kev = kevMod.default || kevMod;

const HUB = 'https://huggingface.co/ai-ecoverse/kev.js/resolve/main/kev-4b-vision';
const MANIFEST = {
  files: { tokenizer: 't.json', tokenizer_config: 'tc.json', head: 'head' },
  variants: { q8f32: { model: 'q/model.onnx', data: ['q/w0'], sizes: { 'q/w0': 5 } } },
  vision: { model: 'v/model.onnx', data: ['v/w0'], sizes: { 'v/w0': 3 } },
};
const FILES = {
  't.json': 't',
  'tc.json': 'tc',
  head: 'h',
  'q/model.onnx': 'm',
  'q/w0': '12345',
  'v/model.onnx': 'm',
  'v/w0': '123',
};
const at = (base, files) =>
  Object.fromEntries(Object.entries(files).map(([name, body]) => [`${base}/${name}`, body]));

async function withHub(hub, work) {
  const saved = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    const answer = hub[url] ?? { status: 404 };
    const { status = 200, location, body = '' } = answer.status ? answer : { body: answer };
    return {
      ok: status < 300,
      status,
      headers: { get: (name) => (name === 'location' ? (location ?? null) : null) },
      arrayBuffer: async () => new TextEncoder().encode(body).buffer,
    };
  };
  try {
    return await withHome((home) => work({ ...home, requests }));
  } finally {
    globalThis.fetch = saved;
  }
}

const hub = {
  ...at(HUB, { ...FILES, 'manifest.json': JSON.stringify(MANIFEST) }),
  [`${HUB}/q/w0`]: { status: 302, location: 'https://cdn.example/w0' },
  'https://cdn.example/w0': '12345',
};
const failure = (work) =>
  work.then(
    () => null,
    (err) => err.message
  );

test('intent pull puts the whole bundle into the cache folder, and then needs nothing more', async () => {
  await withHub(hub, async ({ requests }) => {
    const dir = kev.bundleDir('4b-vision');
    is(dir, path.join(process.env.XDG_CACHE_HOME, 'intent', 'kev-4b-vision'));
    is((await kev.bundleStatus(dir)).missing, ['manifest.json']);
    const said = [];
    is(await kev.pullModel('4b-vision', (line) => said.push(line)), dir);
    is(said, [`7 files, 7 to download (0.00 GB) into ${dir}`]);
    for (const [name, body] of Object.entries(FILES))
      is(fs.readFileSync(path.join(dir, name), 'utf8'), body, name);
    const status = await kev.bundleStatus(dir);
    is([status.files, status.missing, status.manifest.vision.model], [7, [], 'v/model.onnx']);
    const before = requests.length;
    await kev.pullModel('4b-vision', () => {});
    is(requests.length, before);
  });
});

test('a pull that stopped goes on with the files that are missing or short', async () => {
  await withHub(hub, async ({ requests }) => {
    const dir = await kev.pullModel('4b-vision', () => {});
    fs.writeFileSync(path.join(dir, 'q/w0'), '12');
    fs.rmSync(path.join(dir, 'head'));
    const status = await kev.bundleStatus(dir);
    is(status.missing, ['head', 'q/w0']);
    const message = kev.missingWeightsMessage('4b-vision', status);
    ok(message.startsWith('2 of 7 kev-4b-vision weight files are missing'), message);
    ok(message.includes('Download them: intent pull.'), message);
    requests.length = 0;
    await kev.pullModel('4b-vision', () => {});
    is(requests.sort(), ['https://cdn.example/w0', `${HUB}/head`, `${HUB}/q/w0`]);
  });
});

test('a short or failed download is an error and leaves no file behind', async () => {
  for (const [answer, message] of [
    ['1234567', 'expected 5 bytes, received 7'],
    [{ status: 503 }, 'cdn.example answered HTTP 503'],
  ]) {
    await withHub({ ...hub, 'https://cdn.example/w0': answer }, async () => {
      const said = await failure(kev.pullModel('4b-vision', () => {}));
      ok(said.includes(message), said);
      is(fs.readdirSync(path.join(kev.bundleDir('4b-vision'), 'q')).sort(), ['model.onnx']);
    });
  }
});

test('a pull stops at the first file it cannot get', async () => {
  await withHub({ ...hub, [`${HUB}/t.json`]: { status: 403 } }, async ({ requests }) => {
    const said = await failure(kev.pullModel('4b-vision', () => {}));
    is(said, `could not fetch ${HUB}/t.json: huggingface.co answered HTTP 403`);
    ok(!requests.includes(`${HUB}/v/w0`), requests.join('\n'));
  });
});

test('--from URL has a cache folder of its own; what is no bundle is not kept', async () => {
  const url = 'https://models.example/kev-mine/';
  const name = lib.bundleFolder(url);
  ok(/^kev-mine-[0-9a-f]{8}$/.test(name), name);
  is(lib.bundleFolder('https://models.example/kev-mine'), name);
  ok(lib.bundleFolder('https://other.example/kev-mine') !== name);
  is([lib.bundleFolder('/mnt/kev'), lib.bundleFolder('file:///etc/passwd')], [null, null]);
  const base = 'https://models.example/kev-mine';
  await withHub(at(base, { ...FILES, 'manifest.json': JSON.stringify(MANIFEST) }), async () => {
    const dir = await kev.pullUrl(url, name, () => {});
    is(dir, path.join(process.env.XDG_CACHE_HOME, 'intent', 'bundles', name));
    is((await kev.bundleStatus(dir)).missing, []);
  });
  await withHub(at(base, { 'manifest.json': '<html>' }), async () => {
    const said = await failure(kev.pullUrl(url, name, () => {}));
    ok(said.includes('is not a kev bundle manifest'), said);
    ok(!fs.existsSync(path.join(process.env.XDG_CACHE_HOME, 'intent', 'bundles', name)));
  });
});

test('a bundle manifest cannot name files outside its directory', () => {
  const manifest = (model) => ({ ...MANIFEST, variants: { q8f32: { model } } });
  is(kev.bundleFiles(manifest('model.onnx')).length, 6);
  for (const bad of ['../../other/file', '/etc/passwd', 'a/../../b', '', 'a\\..\\b', 7]) {
    let err = null;
    try {
      kev.bundleFiles(manifest(bad));
    } catch (e) {
      err = e;
    }
    ok(err, `refused ${JSON.stringify(bad)}`);
  }
});

test('readSync returns the bytes asked for, and fewer at the end of a file', async () => {
  await withHome(async ({ dir }) => {
    fs.writeFileSync(path.join(dir, 'w'), '0123456789');
    const read = host.readSync(dir);
    const text = (...range) => new TextDecoder().decode(read('w', ...range));
    is([text(2, 3), text(0, 10), text(8, 5)], ['234', '0123456789', '89']);
  });
});

test('--require-gpu refuses a software adapter, and a machine without WebGPU', async () => {
  ok(kev.isSoftwareAdapter({ info: { vendor: 'google', architecture: 'swiftshader' } }));
  ok(kev.isSoftwareAdapter({ info: { isFallbackAdapter: true } }));
  ok(!kev.isSoftwareAdapter({ info: { vendor: 'apple', architecture: 'metal-3' } }));
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const gpu = (requestAdapter) =>
    Object.defineProperty(globalThis, 'navigator', {
      value: { gpu: requestAdapter && { requestAdapter } },
      configurable: true,
    });
  try {
    gpu(null);
    ok((await failure(kev.openModel('/x', { requireGpu: true }))).startsWith('no WebGPU adapter'));
    gpu(async () => ({ info: { vendor: 'google', architecture: 'swiftshader' } }));
    const said = await failure(kev.openModel('/x', { requireGpu: true }));
    ok(said.includes('software adapter (google swiftshader)'), said);
  } finally {
    delete globalThis.navigator;
    if (saved) Object.defineProperty(globalThis, 'navigator', saved);
  }
});
