import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { answer, away, network, REASONS } from './redirects.js';
import { run } from './run.js';

const ID = '7210798564014837035';
const DEAD = 'slicc: refused: this command has no active session for that target.';
const USER = { uid: '42', uniqueId: 'me', nickName: 'Me', secUid: 'MS4mine', region: 'DE' };
const VTT = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nhello there\n';
const STRIP = Buffer.from('jpeg bytes');

const ITEM = {
  id: ID,
  desc: 'a clip',
  author: { uniqueId: 'cats' },
  stats: { playCount: 1500 },
  video: { duration: 8, subtitleInfos: [{ Url: 'https://cdn/x.vtt', LanguageCodeName: 'eng-US' }] },
};

const quick = (fn, ms, ...rest) => setTimeout(fn, Math.min(ms, 1), ...rest);
const unwrap = (value) => {
  try {
    return typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    return value;
  }
};

function tiktok(
  words,
  { api = {}, user = USER, url, item = ITEM, player, dom, die, spawn, fetch, probe, env = {} } = {}
) {
  const calls = [];
  const spawned = [];
  const opened = [];
  let deaths = die ?? 0;
  const pageFetch = async (href, init = {}) => {
    const u = new URL(href, 'https://www.tiktok.com');
    if (u.hostname === 'cdn') return { ok: true, status: 200, text: async () => VTT };
    const call = {
      method: init.method,
      path: u.pathname,
      query: Object.fromEntries(u.searchParams),
      body: init.body,
    };
    calls.push(call);
    const answer = typeof api === 'function' ? api(call) : api[u.pathname];
    if (answer instanceof Error) throw answer;
    const { status = 200, body = answer ?? { status_code: 0 } } = answer?.raw ?? {};
    return { status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
  };
  const document = {
    getElementById: () => ({
      textContent: JSON.stringify({
        __DEFAULT_SCOPE__: {
          'webapp.app-context': { user, region: 'DE', language: 'en', wid: 'device-1' },
          ...(item ? { 'webapp.video-detail': { itemInfo: { itemStruct: item } } } : {}),
        },
      }),
    }),
  };
  const inPage = (source) =>
    new Function('document', 'navigator', 'screen', 'location', 'fetch', `return ${source.trim()}`)(
      document,
      { platform: 'MacIntel', cookieEnabled: true, onLine: true, language: 'en-US' },
      { width: 1, height: 1 },
      { href: 'https://www.tiktok.com/', pathname: '/messages' },
      pageFetch
    );
  const evaluate = async (tab, source) => {
    if (deaths > 0 && tab.targetId === 'T1') {
      deaths--;
      throw new Error(DEAD);
    }
    const scripted = dom?.(source);
    if (scripted !== undefined) return scripted;
    if (source.includes("querySelectorAll('video')")) {
      if (source.includes('return {')) return player ?? { error: 'no-video-element' };
      return 'ok';
    }
    if (source.includes('createElement')) return 'ok';
    if (source.includes('toDataURL')) return `data:image/jpeg;base64,${STRIP.toString('base64')}`;
    return unwrap(await inPage(source));
  };
  const modules = {
    'sliccy:browser': {
      findTab: async () =>
        url === null ? null : { targetId: 'T1', url: url ?? 'https://www.tiktok.com/foryou' },
      ensureTab: async (target, o) => {
        opened.push([target, o.matchUrl.test(target)]);
        return { targetId: 'T2', url: target };
      },
      eval: evaluate,
      evalAsync: evaluate,
    },
    'sliccy:exec': {
      spawn: async (argv) => {
        spawned.push(argv);
        if (spawn) return spawn(argv);
        const stdout =
          argv[1] === 'tab-list'
            ? '1: [AA] https://example.com/ "x" (active)\n2: [T1] https://www.tiktok.com/ "TikTok"\n'
            : '';
        return { stdout, stderr: '', exitCode: 0 };
      },
    },
    mediabunny: {
      ALL_FORMATS: [],
      BufferSource: (bytes) => ({ bytes }),
      Input: ({ source }) => ({
        getPrimaryVideoTrack: async () => {
          if (!probe) throw new Error('unrecognizable format');
          return probe;
        },
        getPrimaryAudioTrack: async () => null,
        computeDuration: async () => (source.bytes.length ? probe.duration : 0),
      }),
    },
    fs,
    os,
    crypto,
  };
  return run('scripts/tiktok.jsh', words, {
    modules,
    env,
    fetch,
    globals: { setTimeout: quick },
  }).then((r) => ({ ...r, calls, spawned, opened }));
}

async function inTemp(work) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-'));
  try {
    return await work(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('video asks for the item from inside the page with the web params', async () => {
  const api = { '/api/item/detail/': { itemInfo: { itemStruct: ITEM } } };
  const r = await tiktok(['video', ID], { api });
  is(r.exitCode, 0, r.stderr);
  is(r.calls.length, 1);
  const { path: at, query } = r.calls[0];
  is(
    [at, query.itemId, query.aid, query.device_id, query.odinId],
    ['/api/item/detail/', ID, '1988', 'device-1', '42']
  );
  ok(r.stdout.includes('plays:    1.5K  (1500)'), r.stdout);
});

test('every read command prints the raw answer with --json, wherever the flag stands', async () => {
  const answer = { status_code: 0, marker: 'raw', itemInfo: { itemStruct: ITEM } };
  for (const words of [
    ['search', 'cats'],
    ['search', 'cats', '--type=video'],
    ['search', 'cats', '--type=user'],
    ['video', ID],
    ['comments', ID],
    ['user-videos', 'MS4x'],
    ['posted'],
    ['reposts'],
    ['liked'],
    ['favorites'],
    ['notice-count'],
    ['notifications'],
    ['studio', 'analytics'],
    ['api', '/api/x/'],
  ]) {
    const [cmd, ...rest] = words;
    const r = await tiktok([cmd, '--json', ...rest], { api: () => answer });
    is(r.exitCode, 0, `${words.join(' ')}: ${r.stderr}`);
    is(JSON.parse(r.stdout), answer, words.join(' '));
  }
});

test('a profile tab defaults to the signed-in account of the page', async () => {
  const r = await tiktok(['liked', '--json']);
  is(r.exitCode, 0, r.stderr);
  is([r.calls[0].path, r.calls[0].query.secUid], ['/api/favorite/item_list/', 'MS4mine']);
});

test('conversations, read-messages and send-message take --json', async () => {
  const list = [{ name: 'Olanski', preview: 'hi', time: '', unread: '1' }];
  const dom = (source) => {
    if (source.includes('out.push({ name, preview')) return list;
    if (source.includes('target.click()')) return { ok: true };
    if (source.includes('bubbles.slice(-40)')) return ['hi', 'there'];
    if (source.includes('box.focus()')) return { ok: true };
    if (source.includes('remaining:')) return { remaining: '' };
    if (source === 'location.pathname') return '/messages';
    return undefined;
  };
  const talk = async (words) => {
    const r = await tiktok([...words, '--json'], { dom });
    is(r.exitCode, 0, r.stderr);
    return { doc: JSON.parse(r.stdout), spawned: r.spawned };
  };
  is((await talk(['conversations'])).doc, list);
  is((await talk(['read-messages', 'Olanski'])).doc, {
    conversation: 'Olanski',
    messages: ['hi', 'there'],
  });
  const text = 'costs $(id) `x` "ok"';
  const sent = await talk(['send-message', 'Olanski', text]);
  is(sent.doc, { sent: true, conversation: 'Olanski', text });
  is(sent.spawned, [
    ['playwright-cli', 'tab-list'],
    ['playwright-cli', 'tab-select', '2', '--foreground'],
    ['playwright-cli', 'type', '--tab=T1', '--', text],
    ['playwright-cli', 'press', 'Enter', '--tab=T1'],
  ]);
});

test('send-message fails when the text cannot be typed, and never presses Enter', async () => {
  const r = await tiktok(['send-message', 'Olanski', 'hello', '--json'], {
    dom: (source) => (source === 'location.pathname' ? '/messages' : { ok: true }),
    spawn: async (argv) => ({
      stdout: '',
      stderr: 'no tab\n',
      exitCode: argv[1] === 'type' ? 1 : 0,
    }),
  });
  is(r.exitCode, 1);
  is(r.stdout, '');
  is(r.stderr, 'Could not type into the message composer: no tab\n');
  ok(!r.spawned.some((argv) => argv[1] === 'press'));
});

test('api honours -X, repeated -q, -d and -i before and after the path', async () => {
  for (const words of [
    ['-X', 'POST', '/some/endpoint/', '-q', 'a=1', '-q', 'b=x=y', '-d', '{"foo":"bar"}', '-i'],
    ['--bare', '--include', '/some/endpoint/', '--method=POST', '--query', 'a=1', '--query=b=x=y'],
  ]) {
    const r = await tiktok(['api', ...words]);
    is(r.exitCode, 0, r.stderr);
    is([r.calls[0].method, r.calls[0].path], ['POST', '/some/endpoint/']);
    is([r.calls[0].query.a, r.calls[0].query.b], ['1', 'x=y']);
    is(r.calls[0].query.aid, words.includes('--bare') ? undefined : '1988');
    is(r.calls[0].body, words.includes('-d') ? '{"foo":"bar"}' : undefined);
    is(r.stderr, 'HTTP 200\n');
  }
  const refused = await tiktok(['api', '/x/', '--json'], { api: { '/x/': { status_code: 5 } } });
  is(refused.exitCode, 1);
  is(JSON.parse(refused.stdout), { status_code: 5 });
});

test('a dead tab is replaced by a new one for a read, never for a POST', async () => {
  const read = await tiktok(['api', '/api/x/'], { die: 1, api: { '/api/x/': { marker: 1 } } });
  is(read.exitCode, 0, read.stderr);
  is(read.opened, [['https://www.tiktok.com/foryou', false]]);
  is(JSON.parse(read.stdout), { marker: 1 });
  const post = await tiktok(['api', '/api/x/', '-X', 'POST'], { die: 9 });
  is(post.exitCode, 1);
  is(post.opened, []);
  is(post.calls, []);
  ok(post.stderr.startsWith(`Error: Page eval failed: ${DEAD}`), post.stderr);
});

test('throttling, a refused session and a missing tab each say what to do', async () => {
  const empty = await tiktok(['video', ID, '--json'], { api: () => ({ raw: { body: '' } }) });
  is([empty.exitCode, empty.stdout, empty.calls.length], [1, '', 2]);
  ok(empty.stderr.includes('Wait ~30s and retry'), empty.stderr);
  const expired = await tiktok(['video', ID], {
    api: () => ({ raw: { status: 401, body: '{}' } }),
  });
  is(expired.exitCode, 1);
  ok(expired.stderr.includes('log into www.tiktok.com'), expired.stderr);
  const none = await tiktok(['video', ID], { url: null });
  is(none.exitCode, 1);
  is(
    none.stderr,
    'Error: No TikTok tab found. Open https://www.tiktok.com in your browser (logged in) and try again.\n'
  );
});

test('an unknown --type or --range is an error, not the default', async () => {
  for (const words of [
    ['search', 'cats', '--type=sound'],
    ['studio', 'analytics', '--range=90d'],
  ]) {
    const r = await tiktok(words);
    is(r.exitCode, 1);
    is(r.calls, []);
    ok(r.stderr.startsWith('Error: unknown --'), r.stderr);
  }
});

test('monday keeps the unread DMs when the activity feed fails, and fails when both do', async () => {
  const dom = (source) => {
    if (source === 'location.pathname') return '/messages';
    if (source.includes('out.push({ name, preview'))
      return [{ name: 'Olanski', preview: 'hi', time: '', unread: '1' }];
    return undefined;
  };
  const api = () => ({ raw: { status: 401, body: '{}' } });
  const half = await tiktok(['monday'], { api, dom });
  is(half.exitCode, 0, half.stderr);
  is(
    JSON.parse(half.stdout).map((i) => i.id),
    ['tiktok-dm-Olanski']
  );
  ok(half.stderr.includes('WARNING: failed to fetch notifications'), half.stderr);
  const none = await tiktok(['monday'], { url: null });
  is(none.exitCode, 1);
  is(JSON.parse(none.stdout), []);
});

const PLAYER = { duration: 8, w: 90, h: 160, ready: 4, href: `https://www.tiktok.com/video/${ID}` };

test('see writes its files into a private state directory', async () => {
  await inTemp(async (dir) => {
    const r = await tiktok(['see', ID, '--frames=2', '--json'], {
      player: PLAYER,
      env: { XDG_STATE_HOME: dir },
    });
    is(r.exitCode, 0, r.stderr);
    const at = path.join(dir, 'tiktok', `see-${ID}`);
    const files = ['captions.vtt', 'filmstrip.jpg', 'summary.json', 'transcript.txt'];
    is(fs.readdirSync(at).sort(), files);
    for (const f of files) is(fs.statSync(path.join(at, f)).mode & 0o777, 0o600, f);
    is(fs.statSync(at).mode & 0o777, 0o700);
    ok(fs.readFileSync(path.join(at, 'filmstrip.jpg')).equals(STRIP));
    const doc = JSON.parse(r.stdout);
    is([doc.dir, doc.author, doc.filmstrip.frames], [at, 'cats', 2]);
    is(doc.cues, [{ start: 1, end: 2.5, text: 'hello there' }]);
  });
});

test('see keeps the transcript when the player never loads, and exits 1', async () => {
  await inTemp(async (dir) => {
    const r = await tiktok(['see', ID, '--json', `--dir=${dir}/out`]);
    is(r.exitCode, 1);
    const doc = JSON.parse(r.stdout);
    ok(doc.filmstripError.startsWith(`No playable <video> element found for ${ID}`));
    is(doc.transcript.cueCount, 1);
    is(fs.readdirSync(`${dir}/out`).sort(), ['captions.vtt', 'summary.json', 'transcript.txt']);
  });
});

test('see and transcript exit 2 for a video without captions', async () => {
  await inTemp(async (dir) => {
    const item = { ...ITEM, video: { duration: 8 } };
    const api = { '/api/item/detail/': { itemInfo: { itemStruct: item } } };
    const see = await tiktok(['see', ID, `--dir=${dir}`, '--json'], { item, api, player: PLAYER });
    is(see.exitCode, 2, see.stderr);
    is(JSON.parse(see.stdout).transcriptErrorKind, 'none');
    const text = await tiktok(['transcript', ID, '--json'], { item, api, player: PLAYER });
    is([text.exitCode, text.stdout], [2, '']);
  });
});

test('filmstrip on its own reports a dead player and exits 1', async () => {
  const r = await tiktok(['filmstrip', ID, '--json']);
  is(r.exitCode, 1);
  is(r.stdout, '');
  ok(r.stderr.startsWith(`Error: No playable <video> element found for ${ID}`), r.stderr);
});

const PORTRAIT = { codedWidth: 1920, codedHeight: 1080, rotation: 90, codec: 'avc', duration: 3 };

async function post(dir, flags, { meta, probe = PORTRAIT, moved = [], kind } = {}) {
  const file = path.join(dir, 'clip.mp4');
  const bytes = Buffer.from(Array.from({ length: 2048 }, (_, i) => i % 256));
  fs.writeFileSync(file, bytes);
  const uploads = [];
  const web = network(async (url, init) => {
    if (moved.includes(new URL(url).host)) return away();
    if (url.startsWith('https://www.tiktok.com/top/v1?')) {
      const StoreInfos = [{ StoreUri: 'store/uri', Auth: 'SpaceKey/x' }];
      const node = { Vid: 'v1', UploadHost: 'up.example', SessionKey: 'sk', StoreInfos };
      return answer({ Result: { InnerUploadAddress: { UploadNodes: [node] } } });
    }
    uploads.push([url, Buffer.from(await init.body.get('file').arrayBuffer())]);
    const video_meta = { Width: 1080, Height: 1920, Duration: 3, Size: bytes.length, ...meta };
    return answer({
      code: 2000,
      data: { post_upload_resp: { results: [{ vid: 'v1', video_meta }] } },
    });
  }, kind);
  const r = await tiktok(['post', ...flags, file], {
    probe,
    api: {
      '/api/v1/video/upload/auth/': {
        video_token_v5: { access_key_id: 'k', secret_acess_key: 's', session_token: 't' },
      },
      '/tiktok/web/project/post/v1/': {
        project_id: 'p1',
        single_post_resp_list: [{ item_id: '99' }],
      },
    },
    fetch: web.fetch,
  });
  const published = r.calls.find((c) => c.path === '/tiktok/web/project/post/v1/');
  return {
    ...r,
    bytes,
    uploads,
    sent: web.calls,
    published: published && JSON.parse(published.body),
  };
}

test('post uploads the exact bytes and publishes to only you, with pure JSON on stdout', async () => {
  await inTemp(async (dir) => {
    const r = await post(dir, ['--json', '--caption=hello', '--no-comment']);
    is(r.exitCode, 0, r.stderr);
    is(r.uploads.length, 1);
    is(r.uploads[0][0], 'https://up.example/upload/v1/store/uri');
    ok(r.uploads[0][1].equals(r.bytes));
    const privacy = r.published.feature_common_info_list[0].privacy_setting_info;
    is([privacy.visibility_type, privacy.allow_comment, privacy.allow_duet], [1, 0, null]);
    is(r.published.single_post_req_list[0].single_post_feature_info.text, 'hello');
    const doc = JSON.parse(r.stdout);
    is([doc.item_id, doc.url, doc.privacy], ['99', 'https://www.tiktok.com/@me/video/99', 'self']);
    ok(r.stderr.includes('1080x1920, 3.00s, avc, no audio'), r.stderr);
  });
});

test('post stops before publishing when the server saw other dimensions or bytes', async () => {
  await inTemp(async (dir) => {
    for (const meta of [{ Width: 480, Height: 360 }, { Size: 4000 }, { Duration: 0 }]) {
      const r = await post(dir, ['--json'], { meta });
      is(r.exitCode, 1);
      is(r.stdout, '');
      is(r.published, undefined);
      ok(r.stderr.includes('NOT publishing'), r.stderr);
    }
    const blind = await post(dir, [], { probe: null });
    is(blind.exitCode, 0, blind.stderr);
    ok(blind.stderr.includes('could not read the dimensions of'), blind.stderr);
  });
});

test('post sends its upload credentials in requests that fail at a redirect', async () => {
  await inTemp(async (dir) => {
    const r = await post(dir, ['--json']);
    is(r.exitCode, 0, r.stderr);
    is(
      r.sent.map((c) => [new URL(c.url).host, c.headers['x-amz-security-token'], c.redirect]),
      [
        ['www.tiktok.com', 't', 'error'],
        ['up.example', undefined, 'error'],
      ]
    );
    is(r.sent[1].headers.Authorization, 'SpaceKey/x');
  });
});

test('post stops at a redirect, asks no other host and publishes nothing', async () => {
  await inTemp(async (dir) => {
    for (const kind of Object.keys(REASONS)) {
      for (const [host, asked] of [
        ['www.tiktok.com', ['www.tiktok.com']],
        ['up.example', ['www.tiktok.com', 'up.example']],
      ]) {
        const r = await post(dir, ['--json'], { moved: [host], kind });
        is([r.exitCode, r.stdout, r.published], [1, '', undefined], `${kind} ${host}`);
        is(
          r.sent.map((c) => new URL(c.url).host),
          asked
        );
        ok(r.stderr.includes(REASONS[kind](`https://${host}`)), r.stderr);
        ok(r.stderr.includes('no other host got the upload credentials'), r.stderr);
      }
    }
  });
});

test('post refuses an unknown privacy and a missing file before it asks TikTok', async () => {
  for (const words of [
    ['post', '/nowhere/clip.mp4'],
    ['post', '/nowhere/clip.mp4', '--privacy=everyone'],
  ]) {
    const r = await tiktok(words);
    is(r.exitCode, 1);
    is(r.calls, []);
  }
});
