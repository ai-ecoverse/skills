import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { eleven, json, KEY, legacyStore, STATE } from './world.js';

const VOICES = { 'GET /voices': () => json({ voices: [] }) };
const stateOf = (fs, file = STATE) => JSON.parse(fs.text(file));

test('auth stores the key under ~/.local/state/elevenlabs, not in skill.config()', async () => {
  const r = await eleven('eleven', ['auth', KEY], { env: {} });
  is(r.exitCode, 0, r.stderr);
  is(stateOf(r.fs), { apiKey: KEY });
  is(r.legacy.writes, []);
  ok(!r.stdout.includes(KEY));
});

test('$XDG_STATE_HOME wins over ~/.local/state', async () => {
  const r = await eleven('eleven', ['auth', KEY, '--json'], { env: { XDG_STATE_HOME: '/xdg' } });
  is(r.exitCode, 0, r.stderr);
  is(stateOf(r.fs, '/xdg/elevenlabs/config.json'), { apiKey: KEY });
  is(r.fs.text(STATE), undefined);
  is(JSON.parse(r.stdout), { stored: true });
});

test('the state directory is 0700 and the file 0600, written by temp file and rename', async () => {
  const fs = nodeFs({ [STATE]: '{}' });
  fs.modes[STATE] = 0o644;
  const r = await eleven('eleven', ['auth', KEY], { fs, env: {} });
  is(r.exitCode, 0, r.stderr);
  is(fs.modes['/home/tester/.local/state/elevenlabs'], 0o700);
  is(fs.modes[STATE], 0o600);
  ok(!fs.ops.some(([op, p]) => op === 'writeFile' && p === STATE), 'never written in place');
  is(Object.keys(fs.files), [STATE]);
});

test('auth --show masks the key, with --json too', async () => {
  const fs = nodeFs({ [STATE]: JSON.stringify({ apiKey: KEY }) });
  const text = await eleven('eleven', ['auth', '--show'], { fs, env: {} });
  is(text.stdout, 'Stored key: sk_tes…6789\n');
  const shown = await eleven('eleven', ['auth', '--show', '--json'], { fs, env: {} });
  is(JSON.parse(shown.stdout), { stored: true, key: 'sk_tes…6789' });
  const none = await eleven('eleven', ['auth', '--show', '--json'], { env: {} });
  is(JSON.parse(none.stdout), { stored: false, key: null });
});

test('a key and defaults left in skill.config() move to the state file once', async () => {
  const old = {
    apiKey: KEY,
    defaultVoice: 'voice000000000000001',
    voiceSettings: { stability: 0.3 },
  };
  const legacy = legacyStore(old);
  const fs = nodeFs();
  const first = await eleven('eleven', ['voices', '--json'], {
    fs,
    legacy,
    env: {},
    routes: VOICES,
  });
  is(first.exitCode, 0, first.stderr);
  is(first.calls[0].headers['xi-api-key'], KEY);
  is(stateOf(fs), old);
  is(fs.modes[STATE], 0o600);
  is(legacy.current().apiKey, null);
  is(legacy.current().voiceSettings, null);
  const writes = legacy.writes.length;
  const second = await eleven('eleven', ['config'], { fs, legacy, env: {} });
  is(JSON.parse(second.stdout).defaultVoice, 'voice000000000000001');
  is(legacy.writes.length, writes, 'the old store is not touched again');
});

test('a read-only old store is reported, and the moved key still works', async () => {
  const legacy = legacyStore({ apiKey: KEY }, { readOnly: true });
  const r = await eleven('say-11', ['--list', '--json'], { legacy, env: {}, routes: VOICES });
  is(r.exitCode, 0, r.stderr);
  is(stateOf(r.fs), { apiKey: KEY });
  ok(r.stderr.includes('could not clear the old skill config'), r.stderr);
  ok(!r.stderr.includes(KEY));
});

test('a broken state file stops with its path instead of reading the old store', async () => {
  const legacy = legacyStore({ apiKey: KEY });
  const fs = nodeFs({ [STATE]: '{not json' });
  const r = await eleven('eleven', ['voices'], { fs, legacy, env: {}, routes: VOICES });
  is(r.exitCode, 1);
  ok(r.stderr.includes(STATE), r.stderr);
  is(r.calls, []);
  is(legacy.writes, []);
});

test('config stores voice settings and --clear-settings forgets them', async () => {
  const fs = nodeFs({ [STATE]: JSON.stringify({ apiKey: KEY }) });
  const set = await eleven('eleven', ['config', '--stability', '0.4', '--style', '0.2'], {
    fs,
    env: {},
  });
  is(JSON.parse(set.stdout).voiceSettings, { stability: 0.4, style: 0.2 });
  is(stateOf(fs), { apiKey: KEY, voiceSettings: { stability: 0.4, style: 0.2 } });
  const cleared = await eleven('eleven', ['config', '--clear-settings'], { fs, env: {} });
  is(JSON.parse(cleared.stdout).voiceSettings, null);
  is(stateOf(fs), { apiKey: KEY });
});
