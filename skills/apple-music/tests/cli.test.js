import test, { is, ok } from 'tst';
import { run } from './run.js';

const TAB = { targetId: 'T1', url: 'https://music.apple.com/de/browse' };
const TOKENS = { devToken: 'dev', userToken: 'user' };

function tab({ found = TAB, tokens = TOKENS, routes = {}, open } = {}) {
  const calls = [];
  const browser = {
    findTab: async (query) => {
      calls.push({ findTab: query.domain });
      return found;
    },
    ensureTab: async (url) => {
      calls.push({ ensureTab: url });
      if (open) return open(url);
      return TAB;
    },
    eval: async () => TAB.url,
    evalAsync: async (_tab, source) => {
      if (typeof source === 'function') {
        calls.push({ tokens: true });
        return tokens;
      }
      const url = new URL(JSON.parse(/fetch\(("[^"]*")/.exec(source)[1]));
      const method = JSON.parse(/method: ("[A-Z]+")/.exec(source)[1]);
      const body = /body: ("(?:[^"\\]|\\.)*"),/.exec(source);
      calls.push({ method, url, body: body ? JSON.parse(JSON.parse(body[1])) : undefined });
      const answer = routes[`${method} ${url.pathname}`];
      if (!answer) return { status: 404, ok: false, data: { errors: [{ status: '404' }] } };
      const status = answer.status ?? 200;
      return { status, ok: status < 400, data: answer.data ?? null };
    },
  };
  return { calls, browser };
}

const am = (words, browser) =>
  run('scripts/apple-music.jsh', words, { modules: { 'sliccy:browser': browser } });

const api = (calls) => calls.filter((c) => c.method);

test('search without a query is a usage error that never touches the browser', async () => {
  const t = tab();
  const r = await am(['search'], t.browser);
  is(r.exitCode, 1);
  is(
    r.stderr,
    'Usage: apple-music search <query> [--type songs|albums|artists|playlists] [--limit N]\n'
  );
  is(t.calls, []);
});

test('without MusicKit tokens the command dies with the sign-in hint before any API call', async () => {
  const t = tab({ tokens: null });
  const r = await am(['playlists'], t.browser);
  is(r.exitCode, 1);
  is(
    r.stderr,
    'Not authenticated. Please sign in to Apple Music in the browser tab and try again.\n'
  );
  is(r.stdout, '');
  is(api(t.calls), []);
});

test('search runs in the tab against the storefront of its URL', async () => {
  const t = tab({
    routes: {
      'GET /v1/catalog/de/search': {
        data: {
          results: { songs: { data: [{ id: '1731434189' }] } },
          resources: {
            songs: {
              1731434189: {
                id: '1731434189',
                attributes: {
                  name: 'What Is Love',
                  artistName: 'Haddaway',
                  albumName: 'The Album',
                  durationInMillis: 270000,
                },
              },
            },
          },
        },
      },
    },
  });
  const r = await am(['search', 'what', 'is', 'love', '--limit', '5'], t.browser);
  is(r.exitCode, 0, r.stderr);
  const [call] = api(t.calls);
  is(call.method, 'GET');
  is(call.url.host, 'amp-api-edge.music.apple.com');
  is(call.url.searchParams.get('term'), 'what is love');
  is(call.url.searchParams.get('limit'), '5');
  is(call.url.searchParams.get('l'), 'de-DE');
  ok(r.stdout.includes('1731434189'));
  ok(r.stdout.includes('What Is Love'));
  ok(r.stdout.includes('4:30'));
  ok(r.stdout.endsWith('\n1 result shown.\n'));
});

test('an expired session dies with the refresh hint and prints nothing', async () => {
  const t = tab({ routes: { 'GET /v1/catalog/de/search': { status: 401 } } });
  const r = await am(['search', 'haddaway'], t.browser);
  is(r.exitCode, 1);
  is(
    r.stderr,
    'Authentication error (HTTP 401). Your Apple Music session may have expired. Please refresh the Apple Music tab and sign in again.\n'
  );
  is(r.stdout, '');
});

test('a playlist whose tracks endpoint answers 404 is shown as empty, not an error', async () => {
  const t = tab({
    routes: {
      'GET /v1/me/library/playlists/p.EMPTY': {
        data: { data: [{ id: 'p.EMPTY', attributes: { name: 'Nothing yet' } }] },
      },
    },
  });
  const r = await am(['playlist', 'p.EMPTY'], t.browser);
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.startsWith('Playlist: Nothing yet\n'));
  ok(r.stdout.endsWith('No tracks in this playlist.\n'));
});

test('another API error ends the command with its status', async () => {
  const t = tab({ routes: { 'DELETE /v1/me/library/playlists/p.X': { status: 500, data: 'x' } } });
  const r = await am(['delete-playlist', 'p.X'], t.browser);
  is(r.exitCode, 1);
  is(r.stderr, 'API error (HTTP 500): "x"\n');
  is(r.stdout, '');
});

test('add-tracks POSTs the catalog ids to the playlist inside the tab', async () => {
  const t = tab({ routes: { 'POST /v1/me/library/playlists/p.A/tracks': { status: 204 } } });
  const r = await am(['add-tracks', 'p.A', '111', '222'], t.browser);
  is(r.exitCode, 0, r.stderr);
  const [call] = api(t.calls);
  is(call.method, 'POST');
  is(call.body, {
    data: [
      { id: '111', type: 'songs' },
      { id: '222', type: 'songs' },
    ],
  });
  is(r.stdout, 'Added 2 tracks to playlist p.A.\n  + 111\n  + 222\n');
});

test('when no tab can be opened the command dies after saying it tried', async () => {
  const t = tab({
    found: null,
    open: () => {
      throw new Error('no browser');
    },
  });
  const r = await am(['playlists'], t.browser);
  is(r.exitCode, 1);
  is(r.stdout, 'No Apple Music tab found. Opening one...\n');
  is(r.stderr, 'Failed to open Apple Music: no browser\n');
  is(api(t.calls), []);
});

test('an unknown command prints the usage, then the error, and exits 1', async () => {
  const r = await am(['frobnicate'], tab().browser);
  is(r.exitCode, 1);
  ok(r.stdout.startsWith('apple-music — Apple Music CLI for SLICC\n'));
  is(r.stderr, 'Unknown command: frobnicate\n');
});
