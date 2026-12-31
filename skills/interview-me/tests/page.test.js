import { readFileSync } from 'node:fs';
import test, { is, ok, rejects } from 'tst';
import { createChunkFlusher } from '../assets/page/lib/chunk-flusher.js';
import { ingestDirectory, searchCollection } from '../assets/page/lib/collections.js';
import { fetchVoices, mintEphemeralToken } from '../assets/page/lib/ephemeral-token.js';
import { synthesizeVoicePreview } from '../assets/page/lib/tts-preview.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

function xai(replies) {
  const calls = [];
  const call = async (request) => {
    calls.push(request);
    const reply = replies[`${request.method} ${request.path}`];
    if (reply instanceof Error) throw reply;
    return reply ?? {};
  };
  return Object.assign(call, { calls });
}

test('a session key is minted for a bounded time', async () => {
  const api = xai({ 'POST /realtime/client_secrets': { value: 'k', expires_at: 1 } });
  is((await mintEphemeralToken(api, 280)).value, 'k');
  is(api.calls[0].body, { expires_after: { seconds: 280 } });
  await rejects(() => mintEphemeralToken(xai({})), /no session key/);
  is(await fetchVoices(xai({ 'GET /tts/voices': new Error('offline') })), null);
});

test('a voice preview must be an MP3', async () => {
  const good = xai({ 'POST /tts': Uint8Array.from([0xff, 0xfb, 1]) });
  is((await synthesizeVoicePreview(good, { text: 'hi', voiceId: 'eve' })).length, 3);
  is(good.calls[0].binary, true);
  const bad = xai({ 'POST /tts': Uint8Array.from([0x7b, 0x22]) });
  await rejects(() => synthesizeVoicePreview(bad, { text: 'hi', voiceId: 'eve' }), /not an MP3/);
});

test('ingest uploads only notes and attaches each one', async () => {
  const api = xai({
    'POST /collections': { collection_id: 'c1' },
    'POST /files': { id: 'f1' },
    'POST /documents/search': { matches: [{ score: 1 }] },
  });
  const listDir = async () => [
    { name: 'a.md', type: 'file' },
    { name: 'b.md', type: 'directory' },
    { name: 'c.png', type: 'file' },
  ];
  is(await ingestDirectory(api, '/notes/', { listDir }), {
    collectionId: 'c1',
    files: [{ filename: 'a.md', fileId: 'f1' }],
  });
  is(api.calls[1].file, '/notes/a.md');
  is(api.calls[2].path, '/collections/c1/documents/f1');
  is((await searchCollection(api, 'c1', 'why')).length, 1);
});

const withTimeout = (promise) => promise;

function store({ failAssembly = false, size } = {}) {
  const files = new Map();
  const calls = [];
  return {
    files,
    calls,
    mkdir: async () => ({}),
    writeFileBinary: async (name, bytes) => {
      files.set(name, bytes);
    },
    readFileBinary: async (name) => files.get(name),
    readDir: async (dir) =>
      [...files.keys()]
        .filter((name) => name.startsWith(`${dir}/`))
        .map((name) => ({ name: name.slice(dir.length + 1), type: 'file' })),
    stat: async (name) => ({ size: size ?? files.get(name).length }),
    async assemble(from, to) {
      calls.push(['assemble', from, to]);
      if (failAssembly) throw new Error('disk full');
      const names = [...files.keys()].filter((name) => name.startsWith(`${from}/`)).sort();
      files.set(to, Uint8Array.from(names.flatMap((name) => [...files.get(name)])));
    },
    async removeParts(dir) {
      calls.push(['removeParts', dir]);
    },
  };
}

async function recorded(slicc) {
  const flusher = createChunkFlusher({
    slicc,
    withTimeout,
    partsDir: '/p',
    name: 'human',
    onDiagnostic() {},
  });
  for (const bytes of [[1, 2], [3], [4, 5, 6]]) flusher.append(new Blob([Uint8Array.from(bytes)]));
  return flusher;
}

test('the recording is assembled on the server and checked against its size', async () => {
  const slicc = store();
  const flusher = await recorded(slicc);
  const result = await flusher.assemble('/s/human.webm');
  is([result.ok, result.method, result.degraded], [true, 'server', false]);
  is([...slicc.files.get('/s/human.webm')], [1, 2, 3, 4, 5, 6]);
  is(await flusher.cleanup(), true);
  is(slicc.calls.at(-1), ['removeParts', '/p']);
  is((await (await recorded(store({ size: 5 }))).assemble('/s/human.webm')).ok, false);
});

test('a failed assembly falls back to the page', async () => {
  const slicc = store({ failAssembly: true });
  const result = await (await recorded(slicc)).assemble('/s/human.webm');
  is([result.ok, result.method, result.degraded], [true, 'page-fallback', true]);
  is([...slicc.files.get('/s/human.webm')], [1, 2, 3, 4, 5, 6]);
});

test('the package and the page carry nothing of SLICC 6', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.bin, { 'interview-me': 'scripts/interview-me.jsh' });
  ok(read('scripts/interview-me.jsh').startsWith('#!/usr/bin/env jsh\n'));
  const page = read('assets/page/index.html');
  is(/slicc\.exec|oauth-token|\/shared\/|__imLoadModule/.test(page), false);
  const skill = read('SKILL.md');
  ok(skill.includes('cd /opt/user && pnpm add'));
  is(/\/shared\/|sprinkle open|SLICC \*\*>= 6/.test(skill), false);
});
