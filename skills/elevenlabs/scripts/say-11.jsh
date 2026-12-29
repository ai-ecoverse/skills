#!/usr/bin/env jsh
// say-11.jsh — ElevenLabs-backed replacement for the built-in `say`.
//
// Single-dash value flags (-v -r -l -o -m) are hand-parsed here because the
// runtime's parseFlags() treats single-dash flags as booleans and would drop
// their values.

const cli = require('sliccy:cli');
const fmt = require('sliccy:fmt');
const L   = require('./elevenlib.js')({
  cli,
  skill: require('sliccy:skill'),
  exec: require('sliccy:exec'),
});

const HELP = `say-11 — speak text with ElevenLabs (drop-in for \`say\`)

  say-11 [-v voice] [-r rate] [-l lang] [-o file [--play]] [-m model] <text>
  say-11 --list | --voices        list available voices

  -v  voice name (partial match) or voice_id
  -r  playback rate 0.25–4 (applied on playback via afplay)
  -l  language hint (ElevenLabs multilingual models auto-detect; optional)
  -o  write audio (MP3) to file instead of playing
  -m  model id (default eleven_multilingual_v2)
  --play          with -o, also play the audio
  --stability n   0–1, lower is more expressive
  --similarity n  0–1, higher is closer to the source voice
  --style n       0–1, higher is more expressive
  --key <k>       override API key
  --json          machine-readable output

Auth: --key | ELEVENLABS_API_KEY | \`eleven auth <key>\`.`;

// Manual argv parse: value flags take the next token; bare/long flags are bools.
function parse(argv) {
  const valueFlags = { '-v': 'voice', '--voice': 'voice', '-r': 'rate', '--rate': 'rate',
    '-l': 'lang', '--lang': 'lang', '-o': 'out', '--out': 'out', '-m': 'model', '--model': 'model',
    '--key': 'key', '--stability': 'stability', '--similarity': 'similarity', '--style': 'style' };
  const boolFlags = { '--list': 'list', '--voices': 'list', '--play': 'play', '--json': 'json', '-h': 'help', '--help': 'help' };
  const opts = {}; const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (Object.prototype.hasOwnProperty.call(valueFlags, a)) { opts[valueFlags[a]] = argv[++i]; }
    else if (a.startsWith('--') && a.includes('=')) { const [k, ...v] = a.split('='); opts[valueFlags[k] || k.slice(2)] = v.join('='); }
    else if (Object.prototype.hasOwnProperty.call(boolFlags, a)) { opts[boolFlags[a]] = true; }
    else rest.push(a);
  }
  return { opts, text: rest.join(' ') };
}

async function main() {
  const { opts, text } = parse(process.argv.slice(2));
  if (opts.help) return cli.help(HELP);

  const key = await L.getKey(opts.key);

  if (opts.list) {
    const voices = await L.listVoices(key);
    if (opts.json) return cli.out(voices);
    const rows = [['voice_id', 'name', 'category']];
    for (const v of voices) rows.push([v.voice_id, fmt.trunc(v.name || '', 44), `[elevenlabs] ${v.category || ''}`]);
    return cli.out(fmt.table(rows));
  }

  if (!text) return cli.die('no text to speak.\n\n' + HELP);
  const rate = opts.rate != null ? Number(opts.rate) : undefined;
  if (rate !== undefined && !(rate >= 0.25 && rate <= 4)) return cli.die(`-r must be a rate from 0.25 to 4 (got ${opts.rate})`, { prefix: 'say-11' });

  const voiceId = await L.resolveVoice(key, opts.voice);
  const cfg = await L.loadConfig();
  const voiceSettings = { ...(cfg.voiceSettings || {}) };
  if (opts.stability != null) voiceSettings.stability = Number(opts.stability);
  if (opts.similarity != null) voiceSettings.similarity_boost = Number(opts.similarity);
  if (opts.style != null) voiceSettings.style = Number(opts.style);
  const buf = await L.tts(key, { text, voiceId, modelId: opts.model || cfg.defaultModel, voiceSettings, languageCode: opts.lang });

  const done = await L.deliver(buf, { out: opts.out, aloud: !opts.out || Boolean(opts.play), rate });
  if (opts.json) return cli.out(done);
  if (opts.out) cli.out(`Wrote ${done.bytes} bytes (MP3) to ${opts.out}`);
  if (done.played) process.stderr.write(`spoke ${done.bytes} bytes via ElevenLabs\n`);
}

await main().catch((e) => {
  cli.die(e.message + (e.status ? ` (HTTP ${e.status})` : ''), { prefix: 'say-11' });
});
