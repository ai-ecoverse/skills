const fs = require('fs');
const os = require('os');
const path = require('path');

const HUB = 'https://huggingface.co';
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

function weightsDir(bundle) {
  const home = process.env.HOME || os.homedir();
  const cache = process.env.XDG_CACHE_HOME || path.join(home, '.cache');
  return path.join(cache, 'decide-quickly', bundle);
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
  if (redirects && location && res.status >= 300 && res.status < 400) {
    return get(new URL(location, url).href, redirects - 1);
  }
  if (!res.ok) throw new Error(`${new URL(url).host} answered HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function fetchFile(url, target, bytes) {
  const data = await get(url).catch((err) => {
    throw new Error(`download of ${url} failed: ${err.message}`);
  });
  if (bytes && data.length !== bytes) {
    throw new Error(`${url}: expected ${bytes} bytes, received ${data.length}`);
  }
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

async function download({ repo, bundle, files, dir, say }) {
  const missing = [];
  for (const file of files) {
    const have = await sizeOf(path.join(dir, file.path));
    if (have === null || (file.bytes && have !== file.bytes)) missing.push(file);
  }
  if (!missing.length) return;
  const total = missing.reduce((sum, file) => sum + (file.bytes || 0), 0);
  const megabytes = (n) => `${(n / 1e6).toFixed(1)} MB`;
  if (total)
    say(`downloading ${missing.length} file(s) of ${bundle} (${megabytes(total)}) to ${dir}`);
  let done = 0;
  let reported = 0;
  const queue = [...missing];
  const worker = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      const url = `${HUB}/${repo}/resolve/main/${bundle}/${file.path}`;
      const received = await fetchFile(url, path.join(dir, file.path), file.bytes);
      done += received;
      if (done - reported >= 1e8) {
        reported = done;
        say(`${megabytes(done)} of ${megabytes(total)}`);
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}

async function weights({ repo, bundle, from, filesOf, say }) {
  const dir = from ? path.resolve(from) : weightsDir(bundle);
  const manifestFile = path.join(dir, 'manifest.json');
  if (from && !fs.existsSync(manifestFile)) throw new Error(`no manifest.json in ${dir}`);
  if (!from) await download({ repo, bundle, files: [{ path: 'manifest.json' }], dir, say });
  const manifest = JSON.parse(await fs.promises.readFile(manifestFile, 'utf8'));
  if (!from) await download({ repo, bundle, files: filesOf(manifest), dir, say });
  return { dir, manifest };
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

async function readArg(spec) {
  if (spec !== undefined && spec !== '-') return fs.promises.readFile(spec, 'utf8');
  return process.stdin.isTTY ? '' : fs.readFileSync(0, 'utf8');
}

function parseArgs(argv, valued, switches) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h') {
      flags.help = true;
      continue;
    }
    if (arg === '-' || !arg.startsWith('-')) {
      positional.push(arg);
      continue;
    }
    const [, name, inline] = /^--([^=]+)(?:=([\s\S]*))?$/.exec(arg) || [];
    if (switches.includes(name) && inline === undefined) {
      flags[name] = true;
      continue;
    }
    if (!valued.includes(name)) throw new Error(`unknown option: ${arg}`);
    const value = inline ?? argv[++i];
    if (!value) throw new Error(`--${name} needs a value`);
    flags[name] = value;
  }
  return { flags, positional };
}

module.exports = { hasWebGpu, loadOrt, weights, readSync, readArg, parseArgs };
