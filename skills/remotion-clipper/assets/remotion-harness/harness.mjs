const log = document.getElementById('log');

async function tell(stage, detail = '', message = '') {
  const line = [stage, detail, message].filter(Boolean).join(' ');
  log.textContent = `${log.textContent}\n${line}`.split('\n').slice(-40).join('\n');
  await fetch('status', {
    method: 'POST',
    body: JSON.stringify({ stage, detail, message }),
  });
}

async function load(name, { url, size }) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  const blob = await response.blob();
  if (blob.size !== size) throw new Error(`${name}: got ${blob.size} of ${size} bytes`);
  return URL.createObjectURL(blob);
}

async function render() {
  const cfg = await (await fetch('cfg.json')).json();
  document.title = `render ${cfg.id}`;
  await tell('loading', 'Remotion');
  const { canRenderMediaOnWeb, renderMediaOnWeb } = await import('@remotion/web-renderer');
  const { buildComposition } = await import('./composition.mjs');
  const urls = {};
  for (const [name, source] of Object.entries(cfg.sources)) {
    await tell('loading', name);
    urls[name] = await load(name, source);
  }
  const { composition, totalFrames } = buildComposition({ cfg, urls, captions: cfg.captions });
  const { container, videoCodec, audioCodec, muted, videoBitrate, audioBitrate } = cfg.render;
  const can = await canRenderMediaOnWeb({
    container,
    videoCodec,
    audioCodec,
    muted,
    width: cfg.width,
    height: cfg.height,
    fps: cfg.fps,
  });
  if (!can.canRender)
    throw new Error(
      `this browser cannot encode ${videoCodec}/${audioCodec} in ${container}: ${can.issues
        .map((issue) => issue.message)
        .join('; ')}`
    );
  await tell('ready');
  await fetch('go');
  const started = performance.now();
  let told = -1;
  const result = await renderMediaOnWeb({
    composition,
    container,
    videoCodec,
    audioCodec,
    muted,
    videoBitrate,
    audioBitrate,
    delayRenderTimeoutInMilliseconds: 120_000,
    onProgress: ({ encodedFrames, renderedFrames }) => {
      const tenth = Math.floor((10 * (encodedFrames ?? renderedFrames ?? 0)) / totalFrames);
      if (tenth <= told) return;
      told = tenth;
      tell('rendering', `${tenth * 10}%`).catch(() => {});
    },
  });
  const blob = await result.getBlob();
  const meta = {
    size: blob.size,
    frames: totalFrames,
    clipSec: Number((totalFrames / cfg.fps).toFixed(3)),
    ms: Math.round(performance.now() - started),
  };
  const sent = await fetch('out', {
    method: 'POST',
    headers: { 'x-render': encodeURIComponent(JSON.stringify(meta)) },
    body: blob,
  });
  if (!sent.ok) throw new Error(await sent.text());
}

render().catch((error) => tell('error', '', String(error?.stack || error)));
