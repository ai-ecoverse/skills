#!/usr/bin/env jsh
const fs = require('fs');
const cli = require('sliccy:cli');
const color = require('sliccy:color');

const SHOT_TYPES = ['split', 'portrait-interviewer', 'portrait-interviewee'];

const loadMedia = () => require('./media.js').createMedia(require('mediabunny'));
const inspectMedia = (path) => loadMedia().inspectMedia(path);

// ---------------------------------------------------------------------------
// validate
// ---------------------------------------------------------------------------

function isPlainString(v) {
  return typeof v === 'string' && v.length > 0;
}

// Paths in an EDL may be absolute (/shared/...) or relative. Relative ones are
// resolved against the DIRECTORY OF THE EDL, not the cwd -- that is what makes
// an EDL plus a sibling assets/ folder portable, and it means a staged EDL
// (whose srcs are rewritten to "assets/<file>") can be re-staged or rendered
// straight out of its own staging dir.
function isAbsolute(p) {
  return typeof p === 'string' && p.startsWith('/');
}
function dirnameOf(p) {
  const abs = isAbsolute(p) ? p : `${process.cwd()}/${p}`;
  const i = abs.lastIndexOf('/');
  return i <= 0 ? '/' : abs.slice(0, i);
}
function resolveFrom(baseDir, p) {
  if (!isPlainString(p)) return p;
  return isAbsolute(p) ? p : `${baseDir}/${p}`;
}

// Where a relative "src" is looked for, in order: next to the EDL, then in the
// EDL's assets/ folder. The second candidate is not a guess -- `stage` writes
// assets/<file> and rewrites the EDL to match, so an EDL that ships bare
// filenames alongside a staged assets/ dir (the shape of
// a staged EDL) resolves without editing it.
function searchDirsFor(baseDir, extra) {
  const dirs = [];
  if (isPlainString(extra)) dirs.push(resolveFrom(process.cwd(), extra).replace(/\/+$/, ''));
  dirs.push(baseDir, `${baseDir}/assets`);
  return dirs;
}
async function locateSrc(src, searchDirs) {
  if (!isPlainString(src)) return null;
  if (isAbsolute(src)) return (fs.existsSync(src)) ? src : null;
  for (const d of searchDirs) {
    const cand = `${d}/${src}`;
    if (fs.existsSync(cand)) return cand;
  }
  return null;
}
function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function validateSource(src, label, errors) {
  if (src == null || typeof src !== 'object') {
    errors.push(`${label}: missing source object`);
    return;
  }
  if (!isPlainString(src.src)) {
    errors.push(`${label}: missing or empty "src"`);
  }
  if (!isFiniteNumber(src.inSec) || src.inSec < 0) {
    errors.push(`${label}: "inSec" must be a number >= 0 (got ${JSON.stringify(src.inSec)})`);
  }
}

async function validateEdl(edl, opts) {
  const errors = [];
  const warnings = [];

  if (typeof edl !== 'object' || edl === null) {
    return { ok: false, errors: ['EDL root must be an object'], warnings };
  }
  for (const key of ['fps', 'width', 'height']) {
    if (!isFiniteNumber(edl[key]) || edl[key] <= 0) {
      errors.push(`root.${key} must be a positive number (got ${JSON.stringify(edl[key])})`);
    }
  }
  if (!Array.isArray(edl.segments) || edl.segments.length === 0) {
    errors.push('root.segments must be a non-empty array');
    return { ok: errors.length === 0, errors, warnings };
  }

  // Track which segments came through structural validation clean, so the
  // (optional) media pass below only touches segments it can safely read
  // fields from -- one bad segment shouldn't hide range errors in the rest.
  const structurallyOk = new Set();

  edl.segments.forEach((seg, i) => {
    const label = `segments[${i}]`;
    const before = errors.length;
    if (typeof seg !== 'object' || seg === null) {
      errors.push(`${label}: not an object`);
      return;
    }
    if (!SHOT_TYPES.includes(seg.shot)) {
      errors.push(`${label}: unknown shot "${seg.shot}" (expected one of ${SHOT_TYPES.join(', ')})`);
    }
    if (!isFiniteNumber(seg.durationSec) || seg.durationSec <= 0) {
      errors.push(`${label}: "durationSec" must be a positive number (got ${JSON.stringify(seg.durationSec)})`);
    }
    if (seg.shot === 'split') {
      if (seg.source) warnings.push(`${label}: has a stray "source" field, split shots use "top"/"bottom"`);
      validateSource(seg.top, `${label}.top`, errors);
      validateSource(seg.bottom, `${label}.bottom`, errors);
      if (seg.audioFrom && !['top', 'bottom', 'both'].includes(seg.audioFrom)) {
        errors.push(`${label}: "audioFrom" must be "top", "bottom", or "both" (got ${JSON.stringify(seg.audioFrom)})`);
      }
    } else if (SHOT_TYPES.includes(seg.shot)) {
      if (seg.top || seg.bottom) warnings.push(`${label}: has stray "top"/"bottom" fields, ${seg.shot} shots use "source"`);
      validateSource(seg.source, `${label}.source`, errors);
    }
    if (errors.length === before) structurallyOk.add(i);
  });

  // Optional pass 2: cross-check against real media, catching "in-point past
  // the end of the source" and "source file doesn't exist" -- the mistakes
  // that actually bite, per the brief. Skippable (large batches / no VFS
  // access to the referenced paths) via --no-check-media. Runs on every
  // structurally-sound segment even if OTHER segments have errors.
  if (opts.checkMedia) {
    const durationCache = new Map();
    const searchDirs = opts.searchDirs || searchDirsFor(opts.baseDir || process.cwd());
    const getDuration = async (src) => {
      if (!durationCache.has(src)) {
        try {
          const abs = await locateSrc(src, searchDirs);
          if (!abs) {
            durationCache.set(src, { error: 'file does not exist' });
          } else {
            const info = await inspectMedia(abs);
            durationCache.set(src, { durationInSeconds: info.durationInSeconds });
          }
        } catch (e) {
          durationCache.set(src, { error: e.message });
        }
      }
      return durationCache.get(src);
    };

    for (let i = 0; i < edl.segments.length; i++) {
      if (!structurallyOk.has(i)) continue;
      const seg = edl.segments[i];
      const label = `segments[${i}]`;
      const checks =
        seg.shot === 'split'
          ? [['top', seg.top], ['bottom', seg.bottom]]
          : [['source', seg.source]];
      for (const [trackLabel, src] of checks) {
        if (!src || !isPlainString(src.src)) continue;
        const info = await getDuration(src.src);
        if (info.error) {
          errors.push(`${label}.${trackLabel}: ${info.error} (${src.src})`);
          continue;
        }
        if (info.durationInSeconds == null) {
          warnings.push(`${label}.${trackLabel}: could not determine duration of ${src.src}, skipping range check`);
          continue;
        }
        const neededEnd = src.inSec + seg.durationSec;
        // small epsilon: frame rounding, container duration fuzz
        if (neededEnd > info.durationInSeconds + 0.05) {
          errors.push(
            `${label}.${trackLabel}: inSec ${src.inSec}s + durationSec ${seg.durationSec}s = ${neededEnd.toFixed(2)}s, ` +
              `but ${src.src} is only ${info.durationInSeconds.toFixed(2)}s long`,
          );
        }
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

function basenameOf(p) {
  const parts = p.split('/');
  return parts[parts.length - 1];
}

async function stageEdl(edl, stagingDir, searchDirs = [process.cwd()]) {
  const assetsDir = `${stagingDir}/assets`;
  await fs.promises.mkdir(assetsDir, { recursive: true });

  const uniqueSrcs = new Set();
  for (const seg of edl.segments) {
    if (seg.shot === 'split') {
      if (seg.top?.src) uniqueSrcs.add(seg.top.src);
      if (seg.bottom?.src) uniqueSrcs.add(seg.bottom.src);
    } else if (seg.source?.src) {
      uniqueSrcs.add(seg.source.src);
    }
  }

  const rewriteMap = new Map(); // original src -> staged relative path
  const copied = [];
  const skipped = [];
  for (const src of uniqueSrcs) {
    const base = basenameOf(src);
    const abs = await locateSrc(src, searchDirs);
    const dest = `${assetsDir}/${base}`;
    if (!abs) {
      skipped.push({ src, reason: `does not exist (looked in ${searchDirs.join(', ')})` });
      continue;
    }
    const srcSize = (await fs.promises.stat(abs)).size;
    // Idempotent: a same-size copy is left alone. Re-copying a 66 MB webcam
    // file on every render retry is minutes of pointless byte shuffling.
    if (abs !== dest && (fs.existsSync(dest)) && (await fs.promises.stat(dest)).size === srcSize) {
      rewriteMap.set(src, `assets/${base}`);
      copied.push({ src, dest, bytes: srcSize, reused: true });
      continue;
    }
    const bytes = await fs.promises.readFile(abs);
    if (abs !== dest) await fs.promises.writeFile(dest, bytes);
    rewriteMap.set(src, `assets/${base}`);
    copied.push({ src, dest, bytes: bytes.length });
  }

  const rewriteSrc = (source) =>
    source && rewriteMap.has(source.src) ? { ...source, src: rewriteMap.get(source.src) } : source;

  const stagedEdl = {
    ...edl,
    segments: edl.segments.map((seg) => {
      if (seg.shot === 'split') {
        return { ...seg, top: rewriteSrc(seg.top), bottom: rewriteSrc(seg.bottom) };
      }
      return { ...seg, source: rewriteSrc(seg.source) };
    }),
  };
  const edlOutPath = `${stagingDir}/edl.staged.json`;
  await fs.promises.writeFile(edlOutPath, JSON.stringify(stagedEdl, null, 2));

  return { assetsDir, edlOutPath, stagedEdl, copied, skipped };
}

async function buildHarness(opts) {
  const { stagedEdl, stagingDir, focusMap, captionsAbs, captionOffsetSec, render, id } = opts;
  const used = new Set();
  for (const seg of stagedEdl.segments)
    for (const source of [seg.top, seg.bottom, seg.source]) if (source?.src) used.add(source.src);

  const sources = {};
  for (const src of used) {
    const base = basenameOf(src);
    const info = await inspectMedia(resolveFrom(stagingDir, src));
    if (!info.dimensions) throw new Error(`${src} has no video track`);
    sources[base] = {
      ...info.dimensions,
      url: `assets/${encodeURIComponent(base)}`,
      size: info.sizeBytes,
      focus: focusMap[base] || focusMap[src] || undefined,
    };
  }

  const rebase = (source) => (source ? { ...source, src: basenameOf(source.src) } : source);
  return {
    id,
    fps: stagedEdl.fps,
    width: stagedEdl.width,
    height: stagedEdl.height,
    segments: stagedEdl.segments.map((seg) =>
      seg.shot === 'split'
        ? { ...seg, top: rebase(seg.top), bottom: rebase(seg.bottom) }
        : { ...seg, source: rebase(seg.source) },
    ),
    sources,
    captions: captionsAbs ? JSON.parse(await fs.promises.readFile(captionsAbs, 'utf8')) : null,
    captionOffsetSec: captionOffsetSec || 0,
    render,
  };
}

// ---------------------------------------------------------------------------
// CLI plumbing
// ---------------------------------------------------------------------------

async function readEdl(path) {
  if (!(fs.existsSync(path))) cli.die(`no such file: ${path}`);
  const text = await fs.promises.readFile(path, 'utf8');
  try {
    return JSON.parse(text);
  } catch (e) {
    cli.die(`${path} is not valid JSON: ${e.message}`);
  }
}

function printIssues(label, list, colorFn) {
  if (list.length === 0) return;
  console.log(colorFn(`${label} (${list.length}):`));
  for (const item of list) console.log('  -', item);
}

async function main() {
  const { positional, flags } = process.argv.parseFlags();
  const [cmd, ...rest] = positional;

  if (!cmd || cmd === 'help' || flags.help || flags.h) {
    cli.help(`remotion -- EDL tooling for the interview-clipping pipeline (runs in SLICC)

Usage:
  remotion validate <edl.json> [--no-check-media]
  remotion inspect <media-file> [--json]
  remotion filmstrip <file> [--frames N] [--width N] [--out <path>] [--json]
  remotion stage <edl.json> <staging-dir> [--assets <dir>]
  remotion render <edl.json> <staging-dir> [--index N] [--out <path|dir>]
                  [--container mp4|webm] [--video-codec h264] [--audio-codec aac]
                  [--captions <file>] [--no-captions] [--muted]
                  [--assets <dir>] [--timeout <sec>]
  remotion transcode <src> <out> [--container webm|mp4] [--video-codec ...] [--audio-codec ...]
                  [--json]

validate  -- schema + (by default) real-media range checks.
inspect   -- dimensions/duration/codec of one file.
filmstrip -- labelled contact sheet of N frames, so you can SEE a render.
stage     -- copy real files (not symlinks) referenced by an EDL into <staging-dir>/assets.
render    -- render the WHOLE EDL (or one segment with --index N) with
             @remotion/web-renderer, in a browser tab. The page and the footage
             come from this command's own local server and stay on this computer.
             Output goes to --out (default <staging-dir>/<edl>.mp4).
transcode -- whole-file container/codec transcode with the browser's WebCodecs.

render notes:
  * relative "src" values resolve against the EDL's directory, then its assets/
    subdir; --assets <dir> adds a first place to look. (validate/stage too.)
  * captions: taken from --captions, else the EDL's "captions" field if present;
    word-level [{t,end,text,speaker}] JSON, karaoke-styled per speaker. With
    --index the caption timeline is shifted to that segment automatically.
  * framing: optional "focus":{x,y} (0..1 of the source frame) on any source, or
    a top-level "focus": {"<file>": {x,y}} map. Default is a centred cover crop.
  * the render tab is brought to the FRONT on purpose -- Chrome throttles hidden
    tabs ~100x and stalls <video> decode. Expect your active tab to change.
  * the tab reaches the local server only through a linked slicc CLI; without
    one, render says so and stops.
`);
    return;
  }

  if (cmd === 'validate') {
    const [edlPath] = rest;
    if (!edlPath) cli.die('usage: remotion validate <edl.json> [--no-check-media]');
    const edl = await readEdl(edlPath);
    const checkMedia = flags['check-media'] !== false && flags['no-check-media'] !== true;
    const result = await validateEdl(edl, {
      checkMedia,
      searchDirs: searchDirsFor(dirnameOf(edlPath), flags.assets),
    });
    printIssues('errors', result.errors, color.red);
    printIssues('warnings', result.warnings, color.yellow);
    if (result.ok) {
      console.log(color.green(`✓ ${edlPath} is valid (${edl.segments.length} segments${checkMedia ? ', media checked' : ''})`));
    } else {
      process.exit(1);
    }
    return;
  }

  if (cmd === 'inspect') {
    const [mediaPath] = rest;
    if (!mediaPath) cli.die('usage: remotion inspect <media-file> [--json]');
    const info = await inspectMedia(mediaPath);
    if (flags.json) {
      cli.out(info);
    } else {
      console.log(`${mediaPath}`);
      console.log(`  container:  ${info.container}`);
      console.log(`  dimensions: ${info.dimensions ? `${info.dimensions.width}x${info.dimensions.height}` : 'unknown'}`);
      console.log(`  duration:   ${info.durationInSeconds.toFixed(3)}s`);
      console.log(`  fps:        ${info.fps ?? 'unknown'}`);
      console.log(`  video:      ${info.videoCodec ?? 'none'}`);
      console.log(`  audio:      ${info.audioCodec ?? 'none'}${info.numberOfAudioChannels ? ` (${info.numberOfAudioChannels}ch @ ${info.sampleRate}Hz)` : ''}`);
      console.log(`  size:       ${info.sizeBytes} bytes`);
      if (info.numberOfFrames != null) console.log(`  frames:     ${info.numberOfFrames}`);
    }
    return;
  }

  if (cmd === 'filmstrip') {
    const [src] = rest;
    if (!src) cli.die('usage: remotion filmstrip <file> [--frames N] [--width N] [--out <path>]');
    if (!fs.existsSync(src)) cli.die(`no such file: ${src}`);
    const within = (value, fallback, min, max) =>
      Math.max(min, Math.min(max, Number.parseInt(value, 10) || fallback));
    const { bytes, times, duration, sheet } = await loadMedia().filmstrip(src, {
      frames: within(flags.frames, 8, 1, 24),
      width: within(flags.width, 170, 64, 480),
    });
    const out = flags.out || `${src.replace(/\.[^./]+$/, '')}-filmstrip.jpg`;
    await fs.promises.writeFile(out, bytes);
    if (flags.json) return cli.out({ src, out, frames: times.length, times, duration, sheet });
    console.log(color.green(`✓ ${out}`));
    console.log(
      color.dim(`  ${times.length} frames from ${duration.toFixed(2)}s, ${sheet.width}x${sheet.height}`),
    );
    return;
  }

  if (cmd === 'stage') {
    const [edlPath, stagingDir] = rest;
    if (!edlPath || !stagingDir) cli.die('usage: remotion stage <edl.json> <staging-dir>');
    const edl = await readEdl(edlPath);
    const result = await stageEdl(edl, stagingDir, searchDirsFor(dirnameOf(edlPath), flags.assets));
    for (const c of result.copied) console.log(color.green('✓'), c.src, '->', c.dest, `(${c.bytes} bytes)`);
    for (const s of result.skipped) console.log(color.red('✗'), s.src, '-', s.reason);
    console.log(`staged EDL written to ${result.edlOutPath}`);
    if (result.skipped.length > 0) process.exit(1);
    return;
  }

  if (cmd === 'render') {
    const [edlPath, stagingDir] = rest;
    if (!edlPath || !stagingDir) {
      cli.die('usage: remotion render <edl.json> <staging-dir> [--index N] [--out <path|dir>] [--container mp4|webm]');
    }
    const edl = await readEdl(edlPath);
    const baseDir = dirnameOf(edlPath);

    const hasIndex = flags.index != null && flags.index !== true;
    const index = hasIndex ? Number(flags.index) : null;
    let segments = edl.segments;
    let captionOffsetSec = 0;
    if (hasIndex) {
      const seg = edl.segments?.[index];
      if (!seg) cli.die(`no segment at index ${index} (edl has ${edl.segments?.length ?? 0})`);
      captionOffsetSec = edl.segments.slice(0, index).reduce((a, x) => a + (x.durationSec || 0), 0);
      segments = [seg];
    }
    const workEdl = { ...edl, segments };

    const searchDirs = searchDirsFor(baseDir, flags.assets);
    const pre = await validateEdl(workEdl, { checkMedia: false, searchDirs });
    if (!pre.ok) {
      printIssues('errors', pre.errors, color.red);
      cli.die('EDL is not renderable (run "remotion validate" for details)');
    }
    printIssues('warnings', pre.warnings, color.yellow);

    const container = flags.container || 'mp4';
    const render = {
      container,
      videoCodec: flags['video-codec'] || (container === 'webm' ? 'vp8' : 'h264'),
      audioCodec: flags['audio-codec'] || (container === 'webm' ? 'opus' : 'aac'),
      muted: flags.muted === true,
      videoBitrate: flags['video-bitrate'] || 'high',
      audioBitrate: flags['audio-bitrate'] || 'high',
    };

    let captionsAbs = null;
    if (flags['no-captions'] !== true) {
      const cand = typeof flags.captions === 'string' ? flags.captions : edl.captions;
      if (cand) {
        const abs = resolveFrom(baseDir, cand);
        if (fs.existsSync(abs)) captionsAbs = abs;
        else cli.warn(`captions file not found: ${abs} (rendering without captions)`);
      }
    }

    const stem = basenameOf(edlPath).replace(/\.json$/i, '') + (hasIndex ? `-seg${index}` : '');
    const ext = container === 'webm' ? 'webm' : container === 'mp4' ? 'mp4' : 'mkv';
    let outPath;
    if (typeof flags.out === 'string') {
      outPath = /\.(mp4|webm|mkv)$/i.test(flags.out) ? flags.out : `${flags.out.replace(/\/+$/, '')}/${stem}.${ext}`;
    } else {
      outPath = `${stagingDir}/${stem}.${ext}`;
    }

    const totalSec = segments.reduce((a, x) => a + (x.durationSec || 0), 0);
    console.log(
      `${edlPath}: ${segments.length} segment${segments.length === 1 ? '' : 's'}, ` +
        `${totalSec.toFixed(2)}s @ ${edl.fps}fps ${edl.width}x${edl.height} -> ${render.videoCodec}/${render.container}`,
    );

    const t0 = Date.now();
    console.log(color.dim('staging assets...'));
    const staged = await stageEdl(workEdl, stagingDir, searchDirs);
    for (const c of staged.copied) {
      console.log(color.dim(`  ${c.reused ? 'reused' : 'copied'} ${c.dest} (${c.bytes} bytes)`));
    }
    if (staged.skipped.length) {
      for (const sk of staged.skipped) console.log(color.red('✗'), sk.src, '-', sk.reason);
      cli.die('missing source media');
    }

    const cfg = await buildHarness({
      stagedEdl: staged.stagedEdl,
      stagingDir,
      focusMap: edl.focus || {},
      captionsAbs,
      captionOffsetSec,
      render,
      id: stem,
    });
    if (cfg.captions) console.log(color.dim(`  captions: ${captionsAbs} (offset ${captionOffsetSec}s)`));

    console.log(color.dim('rendering in a browser tab (@remotion/web-renderer)...'));
    const meta = await require('./render.js').renderInBrowser({
      cfg,
      stagingDir,
      outPath,
      exec: require('sliccy:exec'),
      timeoutMs: (Number(flags.timeout) > 0 ? Number(flags.timeout) : 1800) * 1000,
      log: (line) => console.log(color.dim(`  ${line}`)),
    });
    const wall = (Date.now() - t0) / 1000;
    console.log(
      color.green(
        `✓ ${outPath} (${meta.size} bytes, ${meta.frames} frames, ${meta.clipSec}s) -- ` +
          `render ${(meta.ms / 1000).toFixed(1)}s, ${wall.toFixed(1)}s wall`,
      ),
    );
    console.log(color.dim(`  inspect it: remotion inspect ${outPath}`));
    console.log(color.dim(`  look at it: remotion filmstrip ${outPath} --frames 6 --width 160`));
    return;
  }

  if (cmd === 'transcode') {
    const [src, out] = rest;
    if (!src || !out)
      cli.die('usage: remotion transcode <src> <out> [--container webm] [--video-codec vp8] [--audio-codec opus]');
    if (!fs.existsSync(src)) cli.die(`no such file: ${src}`);
    const { CODECS } = require('./media.js');
    const container = flags.container || (/\.mp4$/i.test(out) ? 'mp4' : 'webm');
    if (!Object.hasOwn(CODECS, container)) cli.die('--container must be webm or mp4');
    const started = Date.now();
    const { bytes } = await loadMedia().transcode(src, {
      container,
      videoCodec: flags['video-codec'] || CODECS[container].video,
      audioCodec: flags['audio-codec'] || CODECS[container].audio,
    });
    await fs.promises.writeFile(out, bytes);
    if (flags.json) return cli.out({ src, out, container, bytes: bytes.length });
    console.log(
      color.green(`✓ transcoded ${src} -> ${out} (${bytes.length} bytes) in ${Date.now() - started}ms`),
    );
    return;
  }

  cli.die(`unknown subcommand: ${cmd} (try "remotion help")`);
}

try {
  await main();
} catch (error) {
  cli.die(error.message, { prefix: 'remotion' });
}
