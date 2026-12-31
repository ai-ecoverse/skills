const path = require('path');

const SCREEN = 'Capture screen 0';
const STATE = 'recording.json';
const STOP_WAIT_MS = 30_000;
const PACKAGES = {
  media: 'slicc-media',
  mediaprobe: 'slicc-media',
  screencapture: 'slicc-capture',
};
const missing = (command) =>
  PACKAGES[command]
    ? `${command} is not installed: cd /opt/user && pnpm add @ai-ecoverse/${PACKAGES[command]}`
    : `${command} is not installed`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (value) => Math.round(value * 1000) / 1000;

function parseSeconds(text, option) {
  if (text === undefined) return undefined;
  const match = /^(\d+(?:\.\d+)?)(s|m|h)?$/.exec(text);
  const seconds = match && Number(match[1]) * { s: 1, m: 60, h: 3600 }[match[2] ?? 's'];
  if (!seconds) throw new Error(`${option} must be a time such as 30, 45s or 5m, not "${text}"`);
  return seconds;
}

function parseSize(text) {
  if (text === undefined) return undefined;
  const match = /^(\d{2,5})x(\d{2,5})$/i.exec(text);
  if (!match) throw new Error(`--size must look like 1280x800, not "${text}"`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

const folderName = (date) =>
  date
    .toISOString()
    .replace(/\.\d+Z$/, '')
    .replace(/:/g, '-');

function parseDevices(text) {
  const found = { cameras: [], microphones: [] };
  let into = null;
  for (const line of text.split('\n')) {
    if (/video devices:/.test(line)) into = found.cameras;
    else if (/audio devices:/.test(line)) into = found.microphones;
    const name = /\] \[\d+\] (.+)$/.exec(line)?.[1];
    if (name && name !== SCREEN) into?.push(name);
  }
  return found;
}

function describe(name, file, probe, { bytes, startOffsetMs }) {
  const video = probe.streams.find((stream) => stream.codec_type === 'video');
  const audio = probe.streams.find((stream) => stream.codec_type === 'audio');
  return {
    name,
    file,
    bytes,
    durationSec: round(
      Number(probe.format?.duration) ||
        Math.max(...probe.streams.map((s) => Number(s.duration) || 0))
    ),
    startOffsetMs,
    width: video?.width ?? null,
    height: video?.height ?? null,
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
  };
}

function summary(manifest, color) {
  const lines = [`${color.green('✓')} ${manifest.folder}`];
  for (const track of manifest.tracks) {
    const size = track.width ? ` ${track.width}x${track.height}` : '';
    const codecs = [track.videoCodec, track.audioCodec].filter(Boolean).join('+');
    lines.push(`  ${track.file}${size} ${track.durationSec}s ${codecs} ${track.bytes} bytes`);
  }
  lines.push(color.dim(`  stopped by: ${manifest.stopReason}`));
  if (manifest.trimStartSec) lines.push(`  trim the first ${manifest.trimStartSec}s`);
  if (manifest.driver)
    lines.push(
      `  driver exited ${manifest.driver.exitCode ?? 'early'} after ${manifest.driver.durationSec}s`
    );
  return lines.join('\n');
}

function createRecorder({ fs, spawn, env, say }) {
  function start(argv, { quiet = false, environment } = {}) {
    const child = spawn(argv[0], argv.slice(1), {
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(environment ? { env: { ...env, ...environment } } : {}),
    });
    const job = { child, stdout: '', stderr: '', startedAt: null, ended: false };
    let live;
    job.live = new Promise((resolve) => {
      live = resolve;
    });
    child.stdout.on('data', (chunk) => {
      job.stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      const text = String(chunk);
      job.stderr += text;
      if (!job.startedAt && /recording\b/.test(text)) {
        job.startedAt = Date.now();
        live();
      }
      if (!quiet && text.trim()) say(text.trimEnd());
    });
    job.done = new Promise((resolve) => {
      const end = (code, error) => {
        job.ended = true;
        job.exitCode = code;
        if (error) job.stderr += error.code === 'ENOENT' ? missing(argv[0]) : error.message;
        live();
        resolve(job);
      };
      child.on('error', (error) => end(127, error));
      child.on('close', (code) => end(code));
    });
    job.interrupt = () => {
      if (!job.ended) child.kill('SIGINT');
    };
    return job;
  }

  async function output(argv) {
    const job = await start(argv, { quiet: true }).done;
    if (job.exitCode)
      throw new Error(job.stderr.trim() || `${argv.slice(0, 2).join(' ')} exited ${job.exitCode}`);
    return job;
  }

  const media = (device, file, extra = []) => [
    'media',
    '-hide_banner',
    '-y',
    '-nostdin',
    '-f',
    'avfoundation',
    '-i',
    device,
    ...extra,
    '-c',
    'copy',
    file,
  ];

  async function openPage(url, size) {
    const opened = await output(['playwright-cli', 'open', url]);
    const tab = /\[targetId: ([0-9A-F]+)\]/i.exec(opened.stdout)?.[1];
    if (!tab) throw new Error(`could not open ${url}`);
    const list = (await output(['playwright-cli', 'tab-list'])).stdout;
    const index = list
      .split('\n')
      .find((line) => line.includes(`[${tab}]`))
      ?.match(/^\s*(\d+):/)?.[1];
    if (index) await output(['playwright-cli', 'tab-select', index, '--foreground']);
    if (size)
      await output(['playwright-cli', 'resize', `${size.width}`, `${size.height}`, '--tab', tab]);
    return tab;
  }

  async function measure(name, file, job, origin) {
    const probe = await output([
      'mediaprobe',
      '-v',
      'error',
      '-show_format',
      '-show_streams',
      '-of',
      'json',
      file,
    ]);
    const { size } = await fs.promises.stat(file);
    return describe(name, path.basename(file), JSON.parse(probe.stdout), {
      bytes: size,
      startOffsetMs: job.startedAt - origin,
    });
  }

  function record(options) {
    const { folder, url, size, driver, lead, duration, mic, camera, pid } = options;
    const state = path.join(folder, STATE);
    const jobs = {};
    let reason = null;
    const finish = (why) => {
      reason ??= why;
      for (const job of Object.values(jobs)) job.interrupt();
    };

    async function begin(name, argv) {
      if (reason) return;
      jobs[name] = start(argv);
      await jobs[name].live;
      if (!jobs[name].startedAt && !reason)
        throw new Error(jobs[name].stderr.trim() || `the ${name} did not start`);
    }

    async function drive(tab) {
      if (lead) await Promise.race([sleep(lead * 1000), jobs.screen.done]);
      if (reason || jobs.screen.ended) return null;
      const at = Date.now();
      const job = start(['sh', driver], { environment: { REC_DIR: folder, REC_TAB: tab ?? '' } });
      job.interrupt = () => job.ended || job.child.kill('SIGTERM');
      jobs.driver = job;
      await job.done;
      const facts = {
        script: driver,
        exitCode: job.exitCode ?? null,
        startSec: round((at - jobs.screen.startedAt) / 1000),
        durationSec: round((Date.now() - at) / 1000),
      };
      if (!duration) finish('driver');
      return facts;
    }

    async function run() {
      await fs.promises.mkdir(folder, { recursive: true, mode: 0o700 });
      await fs.promises.writeFile(state, JSON.stringify({ pid, folder }));
      let ran = null;
      try {
        const tab = url ? await openPage(url, size) : null;
        if (camera) await begin('camera', media(camera, path.join(folder, 'camera.webm')));
        const input = mic ? `${SCREEN}:${mic}` : SCREEN;
        const limit = duration ? ['-t', String(duration)] : [];
        await begin('screen', media(input, path.join(folder, 'screen.webm'), limit));
        if (!jobs.screen?.startedAt) throw new Error('stopped before the recording started');
        const driving = driver ? drive(tab) : null;
        await jobs.screen.done;
        const { exitCode, startedAt } = jobs.screen;
        const elapsed = (Date.now() - startedAt) / 1000;
        if (exitCode && !reason) throw new Error(jobs.screen.stderr.trim());
        finish(duration && elapsed >= duration ? 'duration' : 'user');
        ran = await driving;
        await jobs.camera?.done;
        const tracks = [];
        for (const name of ['screen', 'camera'])
          if (jobs[name])
            tracks.push(
              await measure(name, path.join(folder, `${name}.webm`), jobs[name], startedAt)
            );
        const manifest = {
          version: 2,
          folder,
          startedAt: new Date(startedAt).toISOString(),
          stopReason: reason,
          url: url ?? null,
          tab,
          trimStartSec: ran ? ran.startSec : 0,
          tracks,
          driver: ran,
        };
        await fs.promises.writeFile(
          path.join(folder, 'manifest.json'),
          `${JSON.stringify(manifest, null, 2)}\n`
        );
        return manifest;
      } finally {
        finish('error');
        await Promise.all(Object.values(jobs).map((job) => job.done));
        await fs.promises.rm(state, { force: true });
        if (!fs.readdirSync(folder).length) await fs.promises.rm(folder, { recursive: true });
      }
    }

    return { done: run(), stop: () => finish('stopped') };
  }

  return {
    record,

    running(root) {
      if (!fs.existsSync(root)) return null;
      const name = fs
        .readdirSync(root)
        .sort()
        .findLast((each) => fs.existsSync(path.join(root, each, STATE)));
      return name ? path.join(root, name) : null;
    },

    async stop(folder, kill) {
      const state = path.join(folder, STATE);
      const manifest = path.join(folder, 'manifest.json');
      if (!fs.existsSync(state)) throw new Error(`no recording is running in ${folder}`);
      const { pid } = JSON.parse(await fs.promises.readFile(state, 'utf8'));
      try {
        kill(pid, 'SIGINT');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
        await fs.promises.rm(state, { force: true });
        throw new Error(`the recording in ${folder} had already ended without a manifest`);
      }
      for (let waited = 0; waited < STOP_WAIT_MS && fs.existsSync(state); waited += 200)
        await sleep(200);
      if (!fs.existsSync(manifest)) throw new Error(`the recording in ${folder} did not finish`);
      return JSON.parse(await fs.promises.readFile(manifest, 'utf8'));
    },

    shot: (file, delay) =>
      output(['screencapture', ...(delay ? ['-T', String(Math.ceil(delay))] : []), file]),

    async devices() {
      const argv = [
        'media',
        '-hide_banner',
        '-list_devices',
        'true',
        '-f',
        'avfoundation',
        '-i',
        '',
      ];
      const job = await output(argv);
      return parseDevices(`${job.stdout}\n${job.stderr}`);
    },
  };
}

module.exports = { createRecorder, folderName, parseDevices, parseSeconds, parseSize, summary };
