import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { AUDIO, audio, eleven, json, KEY } from './world.js';

const RACHEL = '21m00Tcm4TlvDq8ikWAM';
const TTS = { [`POST /text-to-speech/${RACHEL}`]: () => audio() };
const VOICES = [
  { voice_id: 'sarah000000000000001', name: 'Sarah', category: 'premade' },
  { voice_id: 'george00000000000001', name: 'George', category: 'premade' },
];
const bytes = (fs, file) => Array.from(fs.files[file]);

test('eleven tts --out writes the audio bytes and plays nothing', async () => {
  const r = await eleven('eleven', ['tts', 'Hallo', '--out', '/home/tester/hallo.mp3'], {
    routes: TTS,
  });
  is(r.exitCode, 0, r.stderr);
  is(bytes(r.fs, '/home/tester/hallo.mp3'), Array.from(AUDIO));
  is(r.stdout, 'Wrote 8 bytes to /home/tester/hallo.mp3\n');
  is(r.spawned, []);
});

test('eleven tts without --out writes to a private temporary folder', async () => {
  const r = await eleven('eleven', ['tts', 'Hallo', '--json'], { routes: TTS });
  is(r.exitCode, 0, r.stderr);
  const done = JSON.parse(r.stdout);
  is(done, { file: '/tmp/elevenlabs-000001/speech.mp3', bytes: 8, played: false });
  is(bytes(r.fs, done.file), Array.from(AUDIO));
});

test('eleven tts --play plays the audio and removes it; with --out it keeps the file', async () => {
  const temp = await eleven('eleven', ['tts', 'Hallo', '--play'], { routes: TTS });
  is(temp.exitCode, 0, temp.stderr);
  is(temp.spawned, [['afplay', '/tmp/elevenlabs-000001/speech.mp3']]);
  is(temp.fs.files, {});
  const kept = await eleven('eleven', ['tts', 'Hallo', '--out', '/home/tester/a.mp3', '--play'], {
    routes: TTS,
  });
  is(kept.spawned, [['afplay', '/home/tester/a.mp3']]);
  is(bytes(kept.fs, '/home/tester/a.mp3'), Array.from(AUDIO));
});

test('eleven api keeps every --query and writes audio to a file', async () => {
  const r = await eleven(
    'eleven',
    ['api', 'GET', '/history', '--query', 'page_size=5', '--query', 'voice_id=a=b'],
    { routes: { 'GET /history': () => json({ history: [] }) } }
  );
  is(r.exitCode, 0, r.stderr);
  is(r.calls[0].query, [
    ['page_size', '5'],
    ['voice_id', 'a=b'],
  ]);
  const sound = await eleven('eleven', ['api', 'GET', '/history/x/audio', '--json'], {
    routes: { 'GET /history/x/audio': () => audio() },
  });
  const done = JSON.parse(sound.stdout);
  is(done, {
    file: '/tmp/elevenlabs-000001/response.mp3',
    bytes: 8,
    contentType: 'audio/mpeg',
  });
  is(bytes(sound.fs, done.file), Array.from(AUDIO));
});

test('say-11 plays at -r with afplay, says so on stderr only, and leaves no file', async () => {
  const r = await eleven('say-11', ['-r', '1.25', 'Hello', 'there'], { routes: TTS });
  is(r.exitCode, 0, r.stderr);
  is(r.stdout, '');
  is(r.stderr, 'spoke 8 bytes via ElevenLabs\n');
  is(JSON.parse(r.calls[0].body).text, 'Hello there');
  is(r.spawned, [['afplay', '-r', '1.25', '/tmp/elevenlabs-000001/speech.mp3']]);
  is(r.fs.files, {});
});

test('say-11 exits 1 when afplay fails, and keeps the audio it paid for', async () => {
  const r = await eleven('say-11', ['Hello', '--json'], {
    routes: TTS,
    spawn: () => ({ stdout: '', stderr: "afplay: needs a click in seven's page\n", exitCode: 1 }),
  });
  is(r.exitCode, 1);
  is(r.stdout, '');
  ok(r.stderr.includes("needs a click in seven's page"), r.stderr);
  ok(r.stderr.includes('/tmp/elevenlabs-000001/speech.mp3'), r.stderr);
  is(bytes(r.fs, '/tmp/elevenlabs-000001/speech.mp3'), Array.from(AUDIO));
  const missing = await eleven('say-11', ['Hello'], {
    routes: TTS,
    spawn: () => ({ stdout: '', stderr: '', exitCode: 127 }),
  });
  is(missing.exitCode, 1);
  ok(missing.stderr.includes('pnpm add -g @ai-ecoverse/slicc-audio'), missing.stderr);
});

test('say-11 -o writes without playing, and --play adds the playback', async () => {
  const quiet = await eleven('say-11', ['-o', '/home/tester/s.mp3', 'Hallo'], { routes: TTS });
  is(quiet.stdout, 'Wrote 8 bytes (MP3) to /home/tester/s.mp3\n');
  is(quiet.spawned, []);
  const both = await eleven('say-11', ['-o', '/home/tester/s.mp3', '--play', 'Hallo', '--json'], {
    routes: TTS,
  });
  is(JSON.parse(both.stdout), { file: '/home/tester/s.mp3', bytes: 8, played: true });
  is(both.spawned, [['afplay', '/home/tester/s.mp3']]);
});

test('say-11 refuses a rate afplay cannot play before it pays for speech', async () => {
  for (const rate of ['175', 'fast', '0']) {
    const r = await eleven('say-11', ['-r', rate, 'Hello'], { routes: TTS });
    is(r.exitCode, 1);
    ok(r.stderr.includes('0.25 to 4'), r.stderr);
    is(r.calls, []);
  }
});

test('say-11 takes --voice=name and the voice settings', async () => {
  const r = await eleven('say-11', ['--voice=sar', '--stability', '0.3', 'Hi'], {
    routes: {
      'GET /voices': () => json({ voices: VOICES }),
      'POST /text-to-speech/sarah000000000000001': () => audio(),
    },
  });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.calls[1].body).voice_settings, { stability: 0.3 });
});

test('say-11 --list --json prints the voices', async () => {
  const r = await eleven('say-11', ['--list', '--json'], {
    routes: { 'GET /voices': () => json({ voices: VOICES }) },
  });
  is(JSON.parse(r.stdout), VOICES);
});

test('hear-11 uploads the exact bytes as multipart, without another program', async () => {
  const fs = nodeFs({ '/home/tester/talk one.mp3': AUDIO });
  const r = await eleven(
    'hear-11',
    ['/home/tester/talk one.mp3', '-l', 'de', '--diarize', '--num-speakers=2'],
    { fs, routes: { 'POST /speech-to-text': () => json({ text: 'hallo welt' }) } }
  );
  is(r.exitCode, 0, r.stderr);
  is(r.stdout, 'hallo welt\n');
  is(r.spawned, []);
  const form = r.calls[0].body;
  is(
    ['model_id', 'language_code', 'diarize', 'num_speakers'].map((k) => form.get(k)),
    ['scribe_v1', 'de', 'true', '2']
  );
  const file = form.get('file');
  is(file.name, 'talk one.mp3');
  is(Array.from(new Uint8Array(await file.arrayBuffer())), Array.from(AUDIO));
  is(r.calls[0].headers, { 'xi-api-key': KEY });
});

test('eleven stt fails with the API message and exit 1, with --json too', async () => {
  const fs = nodeFs({ '/home/tester/a.mp3': AUDIO });
  const routes = {
    'POST /speech-to-text': () => json({ detail: { message: 'Invalid API key' } }, 401),
  };
  for (const words of [
    ['stt', '/home/tester/a.mp3'],
    ['stt', '/home/tester/a.mp3', '--json'],
  ]) {
    const r = await eleven('eleven', words, { fs, routes });
    is(r.exitCode, 1);
    is(r.stdout, '');
    is(r.stderr, 'eleven: Invalid API key (HTTP 401)\n');
  }
});

test('hear-11 checks that the input file exists before it uploads', async () => {
  const r = await eleven('hear-11', ['/home/tester/none.wav']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('file not found: /home/tester/none.wav'));
  is(r.calls, []);
});

test('without a key every command says how to set one, once', async () => {
  for (const [command, words] of [
    ['eleven', ['voices']],
    ['say-11', ['hi']],
  ]) {
    const r = await eleven(command, words, { env: {} });
    is(r.exitCode, 1);
    is(r.stderr.split('No ElevenLabs API key').length, 2, r.stderr);
    is(r.calls, []);
  }
});

test('an unknown command dies once', async () => {
  const r = await eleven('eleven', ['nope']);
  is(r.exitCode, 1);
  is(r.stderr.split('unknown command: nope').length, 2);
  ok(!r.stderr.includes('eleven: Error'));
});
