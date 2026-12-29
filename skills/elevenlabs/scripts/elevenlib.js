const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');

const BASE = 'https://api.elevenlabs.io/v1';
const { origin: ORIGIN } = new URL(BASE);
const REDIRECTS = [301, 302, 303, 307, 308];
const MAX_REDIRECTS = 5;
const DEFAULT_VOICE = '21m00Tcm4TlvDq8ikWAM';
const DEFAULT_MODEL = 'eleven_multilingual_v2';
const DEFAULT_STT_MODEL = 'scribe_v1';
const CONFIG_KEYS = ['apiKey', 'defaultVoice', 'defaultModel', 'voiceSettings'];

let skill;
let exec;
let cli;
let loadedConfig;

function stateDir() {
  const base = process.env.XDG_STATE_HOME || `${process.env.HOME || os.homedir()}/.local/state`;
  return `${base}/elevenlabs`;
}

function stateFile() {
  return `${stateDir()}/config.json`;
}

async function writeConfig(config) {
  const dir = stateDir();
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.promises.chmod(dir, 0o700);
  const file = stateFile();
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.promises.writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    await fs.promises.rename(tmp, file);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  loadedConfig = config;
}

async function migrateLegacyConfig() {
  let legacy;
  try {
    legacy = (await skill.config()) || {};
  } catch {
    return {};
  }
  const moved = {};
  for (const key of CONFIG_KEYS) if (legacy[key] != null) moved[key] = legacy[key];
  if (!Object.keys(moved).length) return {};
  await writeConfig(moved);
  try {
    await skill.config(Object.fromEntries(CONFIG_KEYS.map((key) => [key, null])));
  } catch (err) {
    cli.warn(
      `moved the API key to ${stateFile()} but could not clear the old skill config: ${err.message}`
    );
  }
  return moved;
}

async function loadConfig() {
  if (loadedConfig) return loadedConfig;
  const file = stateFile();
  let text;
  try {
    text = await fs.promises.readFile(file, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw new Error(`cannot read ${file}: ${err.message}`);
    loadedConfig = await migrateLegacyConfig();
    return loadedConfig;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON. Delete it and run \`eleven auth <key>\`.`);
  }
  loadedConfig = parsed && typeof parsed === 'object' ? parsed : {};
  return loadedConfig;
}

async function saveConfig(updates) {
  await writeConfig({ ...(await loadConfig()), ...updates });
}

async function getKey(explicit) {
  const k =
    (typeof explicit === 'string' && explicit) ||
    process.env.ELEVENLABS_API_KEY ||
    (await loadConfig()).apiKey;
  if (!k) {
    throw new Error(
      'No ElevenLabs API key. Set one with `eleven auth <key>`, ' +
        'or pass --key, or export ELEVENLABS_API_KEY.'
    );
  }
  return k;
}

function apiError(res, text) {
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  const msg =
    json?.detail?.message || json?.detail || json?.message || text.slice(0, 300) || res.statusText;
  const err = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
  err.status = res.status;
  return err;
}

function ownUrl(path) {
  const absolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(path);
  let url;
  try {
    url = new URL(absolute ? path : `${BASE}${path.startsWith('/') ? '' : '/'}${path}`);
  } catch {
    throw new Error(`invalid URL: ${path}`);
  }
  if (url.origin !== ORIGIN) {
    throw new Error(
      `refusing to send the API key to ${url.origin}: only ${ORIGIN} gets it. Nothing was sent.`
    );
  }
  return url.href;
}

async function fetchOneHop(url, init) {
  try {
    return await fetch(url, { ...init, redirect: 'manual' });
  } catch (err) {
    const { code, message } = err?.cause || {};
    if (code !== 'ENOTSUP' || !/^redirect:\s*manual\b/i.test(message)) throw err;
  }
  const res = await fetch(url, { ...init, redirect: 'follow' });
  const { origin } = new URL(res.url || url);
  if (origin === ORIGIN) return res;
  await res.body?.cancel();
  throw new Error(
    `ElevenLabs redirected this request to ${origin}, and the network followed it with your API key. ` +
      'Revoke that key in ElevenLabs, then store a new one with `eleven auth <key>`.'
  );
}

async function send(key, url, init = {}) {
  const { method = 'GET' } = init;
  const request = { ...init, headers: { ...init.headers, 'xi-api-key': key } };
  let target = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetchOneHop(target, request);
    const location = REDIRECTS.includes(res.status) && res.headers.get('location');
    if (!location) return res;
    await res.body?.cancel();
    const next = new URL(location, target);
    const repeats = method === 'GET' || res.status === 307 || res.status === 308;
    if (next.origin !== ORIGIN || !repeats) {
      throw new Error(
        `ElevenLabs answered ${res.status} with a redirect to ${next.origin}${next.pathname}. ` +
          'It was not followed, so your API key went nowhere else.'
      );
    }
    target = next.href;
  }
  throw new Error(`ElevenLabs redirected this request more than ${MAX_REDIRECTS} times`);
}

async function api(key, method, path, { body, query } = {}) {
  let url = ownUrl(path);
  if (query && query.length) {
    const qs = new URLSearchParams(query).toString();
    url += (url.includes('?') ? '&' : '?') + qs;
  }
  const headers = {};
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await send(key, url, { method, headers, body: payload });
  if (!res.ok) throw apiError(res, await res.text());
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('json')) {
    return {
      __binary: true,
      contentType: ct,
      buffer: Buffer.from(await res.arrayBuffer()),
      status: res.status,
    };
  }
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: text };
  }
}

async function listVoices(key) {
  const j = await api(key, 'GET', '/voices');
  return j.voices || [];
}

function looksLikeVoiceId(v) {
  return /^[A-Za-z0-9]{20}$/.test(v || '');
}

async function resolveVoice(key, nameOrId) {
  if (!nameOrId) return (await loadConfig()).defaultVoice || DEFAULT_VOICE;
  if (looksLikeVoiceId(nameOrId)) return nameOrId;
  const voices = await listVoices(key);
  const q = String(nameOrId).toLowerCase();
  const exact = voices.find((v) => v.name?.toLowerCase() === q);
  if (exact) return exact.voice_id;
  const partial = voices.find((v) => v.name?.toLowerCase().includes(q));
  if (partial) return partial.voice_id;
  throw new Error(`No voice matching "${nameOrId}". Try \`eleven voices --search ${nameOrId}\`.`);
}

async function tts(key, { text, voiceId, modelId, outputFormat, voiceSettings, languageCode }) {
  const q = outputFormat ? { output_format: outputFormat } : undefined;
  const url =
    `${BASE}/text-to-speech/${voiceId || DEFAULT_VOICE}` +
    (q ? '?' + new URLSearchParams(q).toString() : '');
  const payload = { text, model_id: modelId || DEFAULT_MODEL };
  if (voiceSettings && Object.keys(voiceSettings).length) payload.voice_settings = voiceSettings;
  if (languageCode) payload.language_code = languageCode;
  const res = await send(key, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw apiError(res, await res.text());
  return Buffer.from(await res.arrayBuffer());
}

async function stt(key, { file, modelId, languageCode, diarize, numSpeakers }) {
  const form = new FormData();
  form.append('model_id', modelId || DEFAULT_STT_MODEL);
  if (languageCode) form.append('language_code', languageCode);
  if (diarize) form.append('diarize', 'true');
  if (numSpeakers) form.append('num_speakers', String(numSpeakers));
  form.append('file', new Blob([await fs.promises.readFile(file)]), path.basename(file));
  const res = await send(key, `${BASE}/speech-to-text`, { method: 'POST', body: form });
  const text = await res.text();
  if (!res.ok) throw apiError(res, text);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Unexpected STT response: ${text.slice(0, 300)}`);
  }
}

async function play(file, { rate } = {}) {
  const args = ['afplay'];
  if (rate != null) args.push('-r', String(rate));
  args.push(file);
  const { stderr, exitCode } = await exec.spawn(args);
  if (exitCode === 127) {
    throw new Error(
      'there is no afplay command: install it with `pnpm add -g @ai-ecoverse/slicc-audio`'
    );
  }
  if (exitCode !== 0) throw new Error(String(stderr || '').trim() || `afplay exited ${exitCode}`);
}

async function tempFile(name) {
  return path.join(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'elevenlabs-')), name);
}

async function deliver(audio, { out, aloud, rate } = {}) {
  let file = out || (await tempFile('speech.mp3'));
  await fs.promises.writeFile(file, audio);
  if (aloud) {
    try {
      await play(file, { rate });
    } catch (err) {
      throw new Error(`could not play the audio: ${err.message}\n  It is saved in ${file}`);
    }
    if (!out) {
      await fs.promises.rm(path.dirname(file), { recursive: true, force: true });
      file = null;
    }
  }
  return { file, bytes: audio.length, played: Boolean(aloud) };
}

module.exports = (sliccy) => {
  ({ skill, exec, cli } = sliccy);
  return {
    DEFAULT_VOICE,
    DEFAULT_MODEL,
    loadConfig,
    saveConfig,
    getKey,
    api,
    listVoices,
    resolveVoice,
    tts,
    stt,
    deliver,
    tempFile,
  };
};
