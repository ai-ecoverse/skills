import path from 'node:path';
import test, { is, ok } from 'tst';
import * as messengerModule from '../scripts/intercom-messenger.js';
import { nodeFs } from './node-fs.js';
import { answer, away, network, REASONS } from './redirects.js';
import { run } from './run.js';

const ROTATE = 'https://slack.com/api/tooling.tokens.rotate';
const REFRESH = 'xoxe-1-made-up-refresh-token';
const PAIR = { ok: true, token: 'xoxe.xoxp-new-access', refresh_token: 'xoxe-1-new-refresh' };
const TEAM = 'T06MADEUP01';
const SESSION = 'xoxc-made-up-session-token';
const TAB = { targetId: 'tab1', url: `https://app.slack.com/client/${TEAM}/C0000000001` };
const WHY =
  "Slack can't be reached from its tab, or it answered with a redirect. " +
  'Redirects are not followed, so no other host got the session token';

const rotate = async (web, words = []) => {
  const saved = [];
  const r = await run('scripts/slack-ext.jsh', ['app', 'token-rotate', '--confirm', ...words], {
    env: { SLACK_APP_REFRESH_TOKEN: REFRESH },
    fetch: web.fetch,
    modules: {
      fs: nodeFs(),
      'sliccy:browser': {},
      'sliccy:http': {},
      'sliccy:skill': { config: async (next) => next && saved.push(next) },
    },
  });
  return { ...r, saved };
};

test('token-rotate asks fetch to fail at a redirect', async () => {
  const web = network(() => answer(PAIR));
  const r = await rotate(web);
  is(r.exitCode, 0, r.stderr);
  is(
    web.calls.map((c) => [c.method, c.url, c.redirect, c.body]),
    [['POST', ROTATE, 'error', `refresh_token=${REFRESH}`]]
  );
  is(r.saved, [{ appConfigToken: PAIR.token, appRefreshToken: PAIR.refresh_token }]);
});

test('a redirect ends token-rotate with exit 1, and no other host is asked', async () => {
  for (const kind of Object.keys(REASONS)) {
    for (const words of [[], ['--json']]) {
      const web = network(away, kind);
      const r = await rotate(web, words);
      is([r.exitCode, r.stdout, r.saved], [1, '', []], kind);
      is(
        web.calls.map((c) => c.url),
        [ROTATE]
      );
      ok(r.stderr.includes(REASONS[kind]('https://slack.com')), r.stderr);
      ok(r.stderr.includes('no other host got the refresh token'), r.stderr);
      ok(!r.stderr.includes(REFRESH));
    }
  }
});

test('token-rotate sends nothing on a SLICC that cannot refuse redirects', async () => {
  const web = network(() => answer(PAIR), 'outdated');
  const r = await rotate(web);
  is([r.exitCode, r.stdout, web.calls], [1, '', []]);
  ok(r.stderr.includes('nothing was sent. Reload it'), r.stderr);
});

test('token-rotate is tried three times when Slack is busy', async () => {
  const busy = () => new Response('', { status: 503, headers: { 'retry-after': '0.01' } });
  const up = network(() => (up.calls.length < 3 ? busy() : answer(PAIR)));
  is((await rotate(up)).exitCode, 0);
  is(up.calls.length, 3);
  const down = network(busy);
  const r = await rotate(down);
  is([r.exitCode, down.calls.length], [1, 3]);
  ok(r.stderr.includes('http_error (HTTP 503)'), r.stderr);
});

const MESSAGE = {
  attachments: [{ id: 1, callback_id: 'cb', actions: [{ name: 'approve', type: 'button' }] }],
};
const API = {
  'auth.test': { ok: true, user_id: 'U1' },
  'conversations.history': { ok: true, messages: [MESSAGE] },
  'reactions.get': { ok: true, message: {} },
  'users.info': { ok: true, user: { id: 'U1', name: 'a', profile: {} } },
  'chat.attachmentAction': { ok: true },
  'apps.manifest.export': { ok: true, manifest: { settings: {} } },
  search: { ok: true, results: [{ id: 'U1', name: 'a', profile: {} }] },
  info: { ok: true, results: [] },
};
const methodOf = (url) => path.posix.basename(url);

async function inTab(script, words, refuses = () => false) {
  const calls = [];
  const send = (url, { redirect, body }) => {
    const text = body instanceof FormData ? [...body].join() : String(body);
    calls.push({ method: methodOf(url), redirect, token: text.includes(SESSION) });
    if (refuses(methodOf(url))) throw new TypeError('Failed to fetch');
    return API[methodOf(url)];
  };
  const localConfig = JSON.stringify({ teams: { [TEAM]: { token: SESSION, user_id: 'U1' } } });
  const page = {
    localStorage: { getItem: () => localConfig },
    fetch: async (url, init) => answer(send(url, init)),
  };
  const r = await run(`scripts/${script}`, [`--ws=${TEAM}`, ...words], {
    modules: {
      fs: nodeFs(),
      'sliccy:exec': {},
      'sliccy:http': {},
      'sliccy:skill': { config: async () => null },
      'sliccy:browser': {
        findTab: async () => TAB,
        localStorage: async () => localConfig,
        fetch: async (_tab, url, init) => ({ status: 200, body: send(url, init) }),
        evalAsync: async (_tab, source) =>
          new Function(...Object.keys(page), `return ${source}`)(...Object.values(page)),
      },
    },
  });
  return { ...r, calls };
}
const IN_TAB = [
  ['slack.jsh', ['reactions', 'C1', '1.1', '--json'], 'reactions.get'],
  ['slack.jsh', ['find', 'somebody', '--json'], 'search'],
  ['slack.jsh', ['approve', '1.1', '--channel=D1'], 'chat.attachmentAction'],
  ['slack-ext.jsh', ['status', 'U1', '--json'], 'users.info'],
  ['slack-ext.jsh', ['app', 'export', 'A0123456789', '--session', '--json'], 'auth.test'],
];

test('every request with the session token asks the page to fail at a redirect', async () => {
  for (const [script, words, method] of IN_TAB) {
    const r = await inTab(script, words);
    is(r.exitCode, 0, `${words}: ${r.stderr}`);
    ok(r.calls.some((c) => c.method === method && c.token));
    is(
      r.calls.filter((c) => c.token && c.redirect !== 'error'),
      []
    );
  }
});

test('a request the page refuses ends the command with exit 1 and says why', async () => {
  for (const [script, words, method] of IN_TAB) {
    const r = await inTab(script, words, (m) => m === method);
    is([r.exitCode, r.stdout], [1, ''], words.join(' '));
    is(r.calls.at(-1).method, method, 'nothing is sent after the refusal');
    ok(r.stderr.includes(WHY), r.stderr);
    ok(!r.stderr.includes(SESSION));
  }
});

test('the names of a thread are looked up with a request that fails at a redirect', async () => {
  API['conversations.history'].messages = [{ user: 'U1', ts: '1.1', text: 'hi' }];
  const r = await inTab('slack.jsh', ['history', 'C1']);
  is(r.exitCode, 0, r.stderr);
  is(
    r.calls.filter((c) => c.method === 'info'),
    [{ method: 'info', redirect: 'error', token: true }]
  );
});

const UPLOAD = 'https://files.slack.com/upload/v1/made-up';

const upload = async (web) => {
  const calls = [];
  const localConfig = JSON.stringify({ teams: { [TEAM]: { token: SESSION, user_id: 'U1' } } });
  const answers = {
    'files.getUploadURLExternal': { ok: true, upload_url: UPLOAD, file_id: 'F9' },
    'files.completeUploadExternal': { ok: true, files: [{ id: 'F9' }] },
  };
  const r = await run('scripts/slack.jsh', [`--ws=${TEAM}`, 'upload', 'C1', '/tmp/x.bin'], {
    fetch: web.fetch,
    modules: {
      fs: nodeFs({ '/tmp/x.bin': 'made-up file' }),
      'sliccy:exec': { spawn: async () => ({ exitCode: 0, stdout: 'OK - 12', stderr: '' }) },
      'sliccy:browser': {
        findTab: async () => TAB,
        localStorage: async () => localConfig,
        fetch: async (_tab, url) => {
          calls.push(methodOf(url));
          return { status: 200, body: answers[methodOf(url)] };
        },
      },
    },
  });
  return { ...r, calls };
};

test('upload posts the file with a fetch that fails at a redirect', async () => {
  const web = network(() => answer('OK - 12'));
  const r = await upload(web);
  is(r.exitCode, 0, r.stderr);
  is(
    web.calls.map((c) => [c.method, c.url, c.redirect, String(c.body)]),
    [['POST', UPLOAD, 'error', 'made-up file']]
  );
  is(r.calls, ['files.getUploadURLExternal', 'files.completeUploadExternal']);
});

test('a redirect ends upload with exit 1, and no other host gets the file', async () => {
  for (const kind of Object.keys(REASONS)) {
    const web = network(away, kind);
    const r = await upload(web);
    is([r.exitCode, r.stdout], [1, ''], kind);
    is(
      web.calls.map((c) => c.url),
      [UPLOAD]
    );
    is(r.calls, ['files.getUploadURLExternal'], 'the upload is not completed');
    ok(r.stderr.includes("https://files.slack.com can't be reached, or it answered"), r.stderr);
    ok(r.stderr.includes('no other host got the file'), r.stderr);
    ok(!r.stderr.includes('made-up'), r.stderr);
  }
});

test('upload fails on an HTTP error even when its text says OK', async () => {
  const r = await upload(network(() => answer('not OK', 500)));
  is([r.exitCode, r.stdout, r.calls], [1, '', ['files.getUploadURLExternal']]);
  ok(r.stderr.includes('HTTP 500'), r.stderr);
});

const IDENTITY = 'made-up-user-identity';

function messenger(answers) {
  const calls = [];
  const top = {
    URLSearchParams,
    crypto: globalThis.crypto,
    Intercom: () => {},
    __sliccIcTpl: { body: `app_id=a&user_data=${IDENTITY}`, at: Date.now() },
    fetch: async (url, { redirect, body }) => {
      calls.push([url, redirect, body.get('user_data')]);
      return answers();
    },
  };
  const { makeClient } = messengerModule.default || messengerModule;
  const client = makeClient((source) => new Function('window', `return ${source}`)({ top }));
  return { client, calls };
}
const INTERCOM = 'https://api-iam.intercom.io';
const SENT = [[`${INTERCOM}/messenger/web/conversations`, 'error', IDENTITY]];

test('intercom sends the identity of the user with a fetch that fails at a redirect', async () => {
  const { client, calls } = messenger(() => answer({ conversations: [] }));
  is(await client.conversations(), []);
  is(calls, SENT);
});

test('intercom gives up when the page refuses the request, and says why', async () => {
  const { client, calls } = messenger(() => {
    throw new TypeError('Failed to fetch');
  });
  let err;
  try {
    await client.conversations();
  } catch (e) {
    err = e;
  }
  is([err?.name, err?.code], ['MessengerError', 'network']);
  is(calls, SENT);
  ok(err.message.includes(REASONS.browser(INTERCOM).trim()), err.message);
  ok(err.message.includes('no other host got the messenger session'), err.message);
  ok(!err.message.includes(IDENTITY));
});
