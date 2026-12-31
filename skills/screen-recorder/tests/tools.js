import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEVICES = `[AVFoundation indev @ 0x0] AVFoundation video devices:
[AVFoundation indev @ 0x0] [0] FaceTime HD Camera
[AVFoundation indev @ 0x0] [1] Capture screen 0
[AVFoundation indev @ 0x0] AVFoundation audio devices:
[AVFoundation indev @ 0x0] [0] MacBook Pro Microphone
`;

const probe = JSON.stringify({
  format: { duration: '4.25' },
  streams: [
    { codec_type: 'video', codec_name: 'vp9', width: 1600, height: 900 },
    { codec_type: 'audio', codec_name: 'opus' },
  ],
});

export function createTools({ refuse, installed = true, driverMs = 20, driverExit = 0 } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-recorder-test-'));
  const calls = [];
  const running = new Map();
  const media = (argv, child) => {
    const input = argv[argv.indexOf('-i') + 1];
    if (argv.includes('-list_devices')) {
      child.stderr.emit('data', DEVICES);
      child.emit('close', 0);
      return;
    }
    if (refuse && input.startsWith(refuse)) {
      child.stderr.emit('data', 'media: user cancelled, permission denied\n');
      child.emit('close', 1);
      return;
    }
    if (input.startsWith('Capture'))
      child.stderr.emit(
        'data',
        "media: waiting for a click in SLICC's tab: choose what to share\n"
      );
    fs.writeFileSync(argv.at(-1), 'webm');
    child.stderr.emit('data', 'media: recording…\n');
    running.set(input, child);
    const limit = argv.indexOf('-t');
    if (limit > 0) setTimeout(() => child.emit('close', 0), Number(argv[limit + 1]) * 1000);
  };
  const answers = {
    media,
    mediaprobe: (_, child) => {
      child.stdout.emit('data', probe);
      child.emit('close', 0);
    },
    'playwright-cli': (argv, child) => {
      const text = {
        open: `Opened ${argv[2]} in new tab [targetId: AB12]\n`,
        'tab-list': '1: [FF] https://a "a"\n2: [AB12] https://b "b"\n',
      }[argv[1]];
      if (text) child.stdout.emit('data', text);
      child.emit('close', 0);
    },
    sh: (_, child) => setTimeout(() => child.emit('close', driverExit), driverMs),
    screencapture: (_, child) => child.emit('close', 0),
  };
  const spawn = (command, args, options) => {
    const argv = [command, ...args];
    calls.push({ argv, env: options.env });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = (signal) => {
      calls.push({ killed: argv.at(-1), signal });
      queueMicrotask(() => child.emit('close', 255));
    };
    queueMicrotask(() => {
      if (!installed)
        child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
      else answers[command](argv, child);
    });
    return child;
  };
  return {
    home,
    spawn,
    calls,
    argvs: () => calls.filter(({ argv }) => argv).map(({ argv }) => argv),
    stopSharing: () => running.get('Capture screen 0').emit('close', 0),
    running,
    clean: () => fs.rmSync(home, { recursive: true, force: true }),
  };
}
