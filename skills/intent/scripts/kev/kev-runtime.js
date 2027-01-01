const fs = require('fs');
const path = require('path');
const host = require('./host.js');

const HUB = 'https://huggingface.co/ai-ecoverse/kev.js/resolve/main';
const VARIANT = 'q8f32';
const MODELS = { '4b-vision': 'kev-4b-vision' };
const SIZES = { '4b-vision': '5.4 GB' };

const manifestOf = (dir) => path.join(dir, 'manifest.json');

function bundleDir(model) {
  if (!MODELS[model]) throw new Error(`--model must be one of ${Object.keys(MODELS).join(', ')}`);
  return path.join(host.cacheDir(), MODELS[model]);
}

const insideBundle = (rel) =>
  typeof rel === 'string' &&
  rel !== '' &&
  !rel.startsWith('/') &&
  !rel.includes('\\') &&
  !rel.split('/').some((part) => part === '..' || part === '');

function bundleFiles(manifest) {
  const variant = manifest.variants && manifest.variants[VARIANT];
  if (!variant) throw new Error(`the manifest has no ${VARIANT} variant`);
  const tower = manifest.vision;
  const sizes = { ...(variant.sizes || {}), ...((tower && tower.sizes) || {}) };
  const files = [
    manifest.files.tokenizer,
    manifest.files.tokenizer_config,
    manifest.files.head,
    variant.model,
    ...(variant.data || []),
    ...(tower ? [tower.model, ...(tower.data || [])] : []),
  ];
  for (const rel of files)
    if (!insideBundle(rel))
      throw new Error(`the manifest names a file outside its bundle: ${JSON.stringify(rel)}`);
  return files.map((rel) => ({ path: rel, bytes: sizes[rel] }));
}

async function readManifest(dir) {
  try {
    return JSON.parse(await fs.promises.readFile(manifestOf(dir), 'utf8'));
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw new Error(`${manifestOf(dir)} is not a kev bundle manifest: ${err.message}`);
  }
}

async function bundleStatus(dir) {
  const manifest = await readManifest(dir);
  if (!manifest) return { dir, manifest, files: 0, missing: ['manifest.json'] };
  const files = bundleFiles(manifest);
  const missing = (await host.missingFiles(dir, files)).map((file) => file.path);
  return { dir, manifest, files: files.length, missing };
}

function missingWeightsMessage(model, status) {
  const what = status.manifest
    ? `${status.missing.length} of ${status.files} kev-${model} weight files are missing`
    : `the kev-${model} weights are not downloaded`;
  return `${what} (${status.dir}, ${SIZES[model]} in all). Download them: intent pull. It resumes: files already at full size are skipped.`;
}

function parsesAsManifest(url) {
  return (data) => {
    try {
      JSON.parse(data.toString('utf8'));
    } catch {
      throw new Error(
        `${url} is not a kev bundle manifest; give the URL of the bundle's directory`
      );
    }
  };
}

async function pullBundle({ base, dir, say }) {
  const url = `${base}/manifest.json`;
  if (!(await readManifest(dir)))
    await host.fetchFile(url, manifestOf(dir), { check: parsesAsManifest(url) });
  const files = bundleFiles(await readManifest(dir));
  await host.download({ base, dir, files, say });
  return dir;
}

const pullModel = (model, say) =>
  pullBundle({ base: `${HUB}/${MODELS[model]}`, dir: bundleDir(model), say });

const pullUrl = (url, name, say) =>
  pullBundle({
    base: String(url).replace(/\/+$/, ''),
    dir: path.join(host.cacheDir(), 'bundles', name),
    say,
  });

function isSoftwareAdapter(adapter) {
  const info = adapter.info || {};
  if (info.isFallbackAdapter === true || adapter.isFallbackAdapter === true) return true;
  return /swiftshader/i.test(
    `${info.vendor} ${info.architecture} ${info.device} ${info.description}`
  );
}

async function webGpuAdapter(log) {
  if (!host.hasWebGpu()) return null;
  let adapter = null;
  try {
    adapter = await navigator.gpu.requestAdapter();
  } catch (err) {
    log(`webgpu requestAdapter failed (${err.message || err})`);
    return null;
  }
  if (!adapter) return null;
  const info = adapter.info || {};
  const name = [info.vendor, info.architecture, info.device, info.description]
    .filter(Boolean)
    .join(' ');
  log(`webgpu adapter ${name || '(no info)'}`);
  return { name, software: isSoftwareAdapter(adapter) };
}

async function hasRealGpu() {
  const adapter = await webGpuAdapter(() => {});
  return adapter !== null && !adapter.software;
}

async function openOn(kind, dir, log) {
  const { loadKev } = await import('@ai-ecoverse/kev.js');
  log(`runtime ${kind}`);
  return loadKev((file) => fs.promises.readFile(path.join(dir, file)), {
    ort: await host.loadOrt(kind),
    variant: VARIANT,
    executionProviders: [kind],
    readSync: host.readSync(dir),
    sessionOptions: { logSeverityLevel: 3 },
    cacheName: null,
  });
}

async function openModel(dir, { requireGpu = false, log = () => {} } = {}) {
  const adapter = await webGpuAdapter(log);
  if (requireGpu && !adapter) throw new Error('no WebGPU adapter here, and --require-gpu is set');
  if (adapter?.software) {
    const what = `WebGPU here is a software adapter (${adapter.name || 'fallback'}), not a GPU: every ask runs on the CPU, about 10x slower`;
    if (requireGpu) throw new Error(`${what}. Drop --require-gpu to accept that.`);
    log(`WARNING ${what}`);
  }
  if (!adapter) return openOn('wasm', dir, log);
  try {
    return await openOn('webgpu', dir, log);
  } catch (err) {
    if (requireGpu) throw err;
    log(`webgpu failed (${err.message}); retrying on wasm`);
    return openOn('wasm', dir, log);
  }
}

module.exports = {
  MODELS,
  bundleDir,
  bundleFiles,
  readManifest,
  bundleStatus,
  missingWeightsMessage,
  pullModel,
  pullUrl,
  isSoftwareAdapter,
  hasRealGpu,
  openModel,
};
