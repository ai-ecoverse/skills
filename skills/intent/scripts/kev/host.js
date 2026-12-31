const fs = require('fs');
const os = require('os');
const path = require('path');

const RUNTIMES = {
  webgpu: {
    load: () => import('onnxruntime-web/webgpu'),
    entry: 'onnxruntime-web/webgpu',
    wasm: 'ort-wasm-simd-threaded.asyncify.wasm',
  },
  wasm: {
    load: () => import('onnxruntime-web/wasm'),
    entry: 'onnxruntime-web/wasm',
    wasm: 'ort-wasm-simd-threaded.wasm',
  },
};

const hasWebGpu = () => globalThis.navigator?.gpu != null;

async function loadOrt(kind) {
  const runtime = RUNTIMES[kind];
  const loaded = await runtime.load();
  const ort = loaded.InferenceSession ? loaded : loaded.default;
  const dist = path.dirname(require.resolve(runtime.entry));
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmBinary = await fs.promises.readFile(path.join(dist, runtime.wasm));
  ort.env.logLevel = 'error';
  return ort;
}

function cacheDir() {
  const home = process.env.HOME || os.homedir();
  return path.join(process.env.XDG_CACHE_HOME || path.join(home, '.cache'), 'intent');
}

async function sizeOf(file) {
  try {
    return (await fs.promises.stat(file)).size;
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

async function get(url, redirects = 5) {
  const res = await fetch(url);
  const location = res.headers.get('location');
  if (redirects && location && res.status >= 300 && res.status < 400)
    return get(new URL(location, url).href, redirects - 1);
  if (!res.ok) throw new Error(`${new URL(url).host} answered HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function fetchFile(url, target, { bytes, check = () => {} } = {}) {
  const data = await get(url).catch((err) => {
    throw new Error(`could not fetch ${url}: ${err.message}`);
  });
  if (bytes && data.length !== bytes)
    throw new Error(`${url}: expected ${bytes} bytes, received ${data.length}`);
  check(data);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  const part = `${target}.${crypto.randomUUID()}.part`;
  try {
    await fs.promises.writeFile(part, data);
    await fs.promises.rename(part, target);
  } catch (err) {
    await fs.promises.rm(part, { force: true }).catch(() => {});
    throw err;
  }
  return data.length;
}

async function missingFiles(dir, files) {
  const missing = [];
  for (const file of files) {
    const have = await sizeOf(path.join(dir, file.path));
    if (have === null || (file.bytes && have !== file.bytes)) missing.push(file);
  }
  return missing;
}

const gigabytes = (n) => `${(n / 1e9).toFixed(2)} GB`;

async function download({ base, dir, files, say = () => {} }) {
  const queue = await missingFiles(dir, files);
  const total = queue.reduce((sum, file) => sum + (file.bytes || 0), 0);
  say(`${files.length} files, ${queue.length} to download (${gigabytes(total)}) into ${dir}`);
  let done = 0;
  let reported = 0;
  const worker = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      done += await fetchFile(`${base}/${file.path}`, path.join(dir, file.path), file);
      if (done - reported < 5e8) continue;
      reported = done;
      say(`${gigabytes(done)} of ${gigabytes(total)}`);
    }
  };
  const stopAll = (err) => {
    queue.length = 0;
    throw err;
  };
  const ended = await Promise.allSettled([1, 2, 3].map(() => worker().catch(stopAll)));
  const failed = ended.find(({ status }) => status === 'rejected');
  if (failed) throw failed.reason;
}

function readSync(dir) {
  const open = new Map();
  return (file, offset, length) => {
    if (!open.has(file)) open.set(file, fs.openSync(path.join(dir, file), 'r'));
    const bytes = new Uint8Array(length);
    let got = 0;
    while (got < length) {
      const n = fs.readSync(open.get(file), bytes, got, length - got, offset + got);
      if (!n) break;
      got += n;
    }
    return bytes.subarray(0, got);
  };
}

module.exports = { hasWebGpu, loadOrt, cacheDir, fetchFile, missingFiles, download, readSync };
