import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { run } from './run.js';
import { createTools } from './tools.js';

const recorder = (tools, words) =>
  run('scripts/screen-recorder.jsh', words, {
    modules: { fs, os: { homedir: () => tools.home }, child_process: { spawn: tools.spawn } },
  });

const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
};

test('record with a voice, a camera and a limit writes both files and a manifest', async () => {
  const tools = createTools();
  const words = [
    'record',
    '--duration',
    '0.2',
    '--mic',
    '--camera',
    'FaceTime HD Camera',
    '--json',
  ];
  const r = await recorder(tools, words);
  is(r.exitCode, 0, r.stderr);
  const manifest = JSON.parse(r.stdout);
  is(path.dirname(manifest.folder), path.join(tools.home, 'recordings'));
  is(manifest.stopReason, 'duration');
  is(
    manifest.tracks.map(({ name, file, width, height, durationSec }) => [
      name,
      file,
      width,
      height,
      durationSec,
    ]),
    [
      ['screen', 'screen.webm', 1600, 900, 4.25],
      ['camera', 'camera.webm', 1600, 900, 4.25],
    ]
  );
  const [camera, screen] = tools.argvs();
  is(camera[camera.indexOf('-i') + 1], 'FaceTime HD Camera');
  is(screen[screen.indexOf('-i') + 1], 'Capture screen 0:default');
  is(screen[screen.indexOf('-t') + 1], '0.2');
  is(tools.calls.filter(({ killed }) => killed).length, 1);
  is(fs.readdirSync(manifest.folder).sort(), ['camera.webm', 'manifest.json', 'screen.webm']);
  ok(r.stderr.includes('waiting for a click'), r.stderr);
  tools.clean();
});

test('Stop sharing ends a recording without a limit', async () => {
  const tools = createTools();
  const done = recorder(tools, ['record', '--json']);
  await until(() => tools.running.size);
  tools.stopSharing();
  const r = await done;
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout).stopReason, 'user');
  is(JSON.parse(r.stdout).trimStartSec, 0);
  tools.clean();
});

test('a driver runs in the opened tab after the lead, and ends the recording', async () => {
  const tools = createTools({ driverExit: 3 });
  const script = path.join(tools.home, 'demo.sh');
  fs.writeFileSync(script, 'true');
  const words = ['record', '--url', 'https://b', '--size', '1280x800', '--driver', script];
  const r = await recorder(tools, [...words, '--lead', '0.1', '--json']);
  is(r.exitCode, 0, r.stderr);
  const manifest = JSON.parse(r.stdout);
  is([manifest.stopReason, manifest.tab, manifest.driver.exitCode], ['driver', 'AB12', 3]);
  ok(manifest.trimStartSec >= 0.1);
  is(tools.argvs().slice(0, 4), [
    ['playwright-cli', 'open', 'https://b'],
    ['playwright-cli', 'tab-list'],
    ['playwright-cli', 'tab-select', '2', '--foreground'],
    ['playwright-cli', 'resize', '1280', '800', '--tab', 'AB12'],
  ]);
  const driver = tools.calls.find(({ argv }) => argv?.[0] === 'sh');
  is([driver.env.REC_TAB, driver.env.REC_DIR], ['AB12', manifest.folder]);
  tools.clean();
});

test('a refused prompt fails with its reason, stops the camera and leaves no manifest', async () => {
  const tools = createTools({ refuse: 'Capture' });
  const r = await recorder(tools, ['record', '--camera']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('user cancelled'), r.stderr);
  is(tools.calls.at(-1).signal, 'SIGINT');
  const [name] = fs.readdirSync(path.join(tools.home, 'recordings'));
  is(fs.readdirSync(path.join(tools.home, 'recordings', name)), ['camera.webm']);
  tools.clean();
});

test('a machine without media says how to install it and leaves no folder', async () => {
  const tools = createTools({ installed: false });
  const r = await recorder(tools, ['record']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('pnpm add @ai-ecoverse/slicc-media'), r.stderr);
  is(fs.readdirSync(path.join(tools.home, 'recordings')), []);
  const shot = await recorder(tools, ['shot', path.join(tools.home, 'a.png')]);
  is(shot.exitCode, 1);
  ok(shot.stderr.includes('pnpm add @ai-ecoverse/slicc-capture'), shot.stderr);
  const page = await recorder(tools, ['record', '--url', 'https://b']);
  ok(page.stderr.includes('playwright-cli is not installed'), page.stderr);
  tools.clean();
});

test('devices leaves out the screen; shot passes the delay on', async () => {
  const tools = createTools();
  is(JSON.parse((await recorder(tools, ['devices', '--json'])).stdout), {
    cameras: ['FaceTime HD Camera'],
    microphones: ['MacBook Pro Microphone'],
  });
  const file = path.join(tools.home, 'a.png');
  is((await recorder(tools, ['shot', file, '--delay', '3s'])).exitCode, 0);
  is(tools.argvs().at(-1), ['screencapture', '-T', '3', file]);
  tools.clean();
});

test('list and show read finished recordings only', async () => {
  const tools = createTools();
  is((await recorder(tools, ['show'])).exitCode, 1);
  for (const name of ['2026-01-01T10-00-00', '2026-01-02T10-00-00', '2026-01-03T10-00-00'])
    fs.mkdirSync(path.join(tools.home, 'recordings', name), { recursive: true });
  const manifest = (name) => path.join(tools.home, 'recordings', name, 'manifest.json');
  for (const name of ['2026-01-01T10-00-00', '2026-01-02T10-00-00'])
    fs.writeFileSync(manifest(name), JSON.stringify({ folder: name, tracks: [] }));
  is((await recorder(tools, ['list'])).stdout, '2026-01-01T10-00-00\n2026-01-02T10-00-00\n');
  is(JSON.parse((await recorder(tools, ['show', '--json'])).stdout).folder, '2026-01-02T10-00-00');
  is((await recorder(tools, ['show', '2026-01-03T10-00-00'])).exitCode, 1);
  tools.clean();
});

test('bad flags fail before anything is recorded', async () => {
  const tools = createTools();
  for (const words of [
    ['--duration', 'long'],
    ['--duration', '0'],
    ['--size', '1280x800'],
    ['--url', 'file:///etc/passwd'],
    ['--url', 'https://b', '--size', 'big'],
    ['--driver', '/nowhere.sh'],
    ['--lead', '3'],
    ['--duration'],
  ])
    is((await recorder(tools, ['record', ...words])).exitCode, 1, words.join(' '));
  is(tools.calls, []);
  tools.clean();
});

test('--help prints the usage', async () => {
  const tools = createTools();
  for (const words of [['--help'], [], ['record', '-h']]) {
    const r = await recorder(tools, words);
    is(r.exitCode, 0, r.stderr);
    ok(r.stdout.startsWith('screen-recorder — record the screen'));
  }
  tools.clean();
});
