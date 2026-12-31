import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { answer, away, network, REASONS } from './redirects.js';
import { run } from './run.js';

const TOKEN = 'https://oauth2.googleapis.com/token';
const REVOKE = 'https://oauth2.googleapis.com/revoke';
const SECRETS = ['made-up-client-secret', 'made-up-refresh-token'];
const ENV = {
  GWS_CLIENT_ID: 'made-up-id',
  GWS_CLIENT_SECRET: SECRETS[0],
  GWS_REFRESH_TOKEN: SECRETS[1],
};
const STORED = {
  client_id: 'made-up-id',
  client_secret: SECRETS[0],
  refresh_token: SECRETS[1],
  access_token: 'stale',
  expires_at: 1,
};
const REFRESHES = [
  [['mail', '--json'], { env: ENV }],
  [['mail', '--json'], { config: STORED }],
  [['auth', '--json'], { env: ENV }],
  [['monday'], { env: ENV }],
  [['login', '--from-file', '/creds.json'], {}],
];

async function gmail(words, web, { env = {}, config = null } = {}) {
  const store = { config, writes: 0 };
  const fs = nodeFs({ '/creds.json': JSON.stringify(STORED) });
  const r = await run('scripts/gmail.jsh', words, {
    env,
    fetch: web.fetch,
    modules: {
      fs,
      'node:fs': fs,
      'sliccy:exec': { spawn: async () => ({ exitCode: 127, stdout: '', stderr: '' }) },
      'sliccy:skill': {
        config: async (next) => {
          if (next === undefined) return store.config;
          store.writes++;
          store.config = next;
        },
      },
      'sliccy:http': {
        client: ({ token }) => ({
          get: async (route) => {
            await token();
            return route === '/profile' ? { emailAddress: 'me@example.com' } : { messages: [] };
          },
        }),
      },
    },
  });
  return { ...r, store };
}
const granted = (url) =>
  url === TOKEN ? answer({ access_token: 'fresh', expires_in: 3600 }) : answer({});
const sent = (web) =>
  web.calls
    .filter((c) => c.body)
    .map((c) => [c.method, c.url, c.redirect, SECRETS.map((s) => c.body.includes(s))]);

test('every request with the refresh token asks fetch to fail at a redirect', async () => {
  for (const [words, world] of REFRESHES) {
    const web = network(granted);
    const r = await gmail(words, web, world);
    is(r.exitCode, 0, `${words}: ${r.stderr}`);
    is(sent(web), [['POST', TOKEN, 'error', [true, true]]], words.join(' '));
  }
  const web = network(granted);
  const r = await gmail(['logout'], web, { config: STORED });
  is(r.exitCode, 0, r.stderr);
  is(sent(web), [['POST', REVOKE, 'error', [false, true]]]);
});

test('a redirect of the token refresh ends the command with exit 1, and no other host is asked', async () => {
  for (const kind of Object.keys(REASONS)) {
    for (const [words, world] of REFRESHES) {
      const web = network(away, kind);
      const r = await gmail(words, web, world);
      is([r.exitCode, r.stdout], [1, ''], `${kind} ${words}`);
      is(
        web.calls.map((c) => c.url),
        [TOKEN]
      );
      ok(r.stderr.includes(REASONS[kind]('https://oauth2.googleapis.com')), r.stderr);
      ok(r.stderr.includes('no other host got the refresh token'), r.stderr);
      ok(!SECRETS.some((s) => r.stderr.includes(s)), r.stderr);
      is(r.store.writes, 0, 'the stored credentials stay');
    }
  }
});

test('logout clears the credentials at a redirect too, but exits 1 and says that the token still works', async () => {
  for (const kind of Object.keys(REASONS)) {
    const web = network(away, kind);
    const r = await gmail(['logout'], web, { config: STORED });
    is(r.exitCode, 1);
    is(
      web.calls.map((c) => c.url),
      [REVOKE]
    );
    is([r.store.config.refresh_token, r.store.config.client_secret], ['', '']);
    ok(r.stderr.includes('Google did not revoke the refresh token'), r.stderr);
    ok(r.stderr.includes(REASONS[kind]('https://oauth2.googleapis.com')), r.stderr);
    ok(r.stderr.includes('The token still works'), r.stderr);
    ok(!SECRETS.some((s) => (r.stdout + r.stderr).includes(s)), r.stderr);
  }
});

test('a SLICC that cannot refuse redirects sends nothing and says to update it', async () => {
  for (const [words, world] of [...REFRESHES, [['logout'], { config: STORED }]]) {
    const web = network(granted, 'outdated');
    const r = await gmail(words, web, world);
    is([r.exitCode, web.calls], [1, []], words.join(' '));
    ok(r.stderr.includes('nothing was sent. Reload it'), r.stderr);
  }
});
