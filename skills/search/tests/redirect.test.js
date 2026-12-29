import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { is, ok } from 'tst';
import { runJsh } from './jsh-runtime.js';
import { answer, away, network, REASONS } from './redirects.js';

const SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'scripts',
  'search.jsh'
);
const KEY = 'made-up-key';
const PROVIDERS = [
  ['brave', 'BRAVE_API_KEY', 'https://api.search.brave.com', 'X-Subscription-Token', KEY],
  ['exa', 'EXA_API_KEY', 'https://api.exa.ai', 'x-api-key', KEY],
  ['tavily', 'TAVILY_API_KEY', 'https://api.tavily.com', 'Authorization', `Bearer ${KEY}`],
  ['kagi', 'KAGI_API_KEY', 'https://kagi.com', 'Authorization', `Bearer ${KEY}`],
];
const search = (words, env, web) => runJsh(SCRIPT, ['q', ...words], env, web.fetch);

test('every provider gets its key in a request that fails at a redirect', async () => {
  for (const [provider, name, origin, header, value] of PROVIDERS) {
    const web = network(() => answer({}));
    const r = await search(['--provider', provider, '--json'], { [name]: KEY }, web);
    is([r.exitCode, r.stdout], [0, '[]'], r.stderr);
    is(
      web.calls.map((c) => [new URL(c.url).origin, c.headers[header], c.redirect]),
      [[origin, value, 'error']]
    );
  }
});

test('a redirect ends the search with exit 1, and no other host is asked', async () => {
  for (const kind of Object.keys(REASONS)) {
    for (const [provider, name, origin] of PROVIDERS) {
      const web = network(away, kind);
      const r = await search(['--provider', provider, '--json'], { [name]: KEY }, web);
      is([r.exitCode, r.stdout], [1, ''], `${kind} ${provider}`);
      is(
        web.calls.map((c) => new URL(c.url).origin),
        [origin]
      );
      ok(r.stderr.includes(`network error — ${REASONS[kind](origin)}`), r.stderr);
      ok(r.stderr.includes('no other host got the API key'), r.stderr);
      ok(!r.stderr.includes(KEY));
    }
  }
});

test('auto goes on to the next provider after a redirect, with its own key only', async () => {
  const web = network((url) => (url.includes('brave') ? away() : answer({})));
  const env = { BRAVE_API_KEY: 'brave-key', EXA_API_KEY: 'exa-key' };
  const r = await search(['--json'], env, web);
  is([r.exitCode, r.stdout], [0, '[]'], r.stderr);
  is(
    web.calls.map((c) => [
      new URL(c.url).origin,
      c.headers['X-Subscription-Token'],
      c.headers['x-api-key'],
    ]),
    [
      ['https://api.search.brave.com', 'brave-key', undefined],
      ['https://api.exa.ai', undefined, 'exa-key'],
    ]
  );
});

test('a SLICC that cannot refuse redirects sends nothing and says to update it', async () => {
  const web = network(() => answer({}), 'outdated');
  const r = await search(['--json'], { BRAVE_API_KEY: KEY }, web);
  is([r.exitCode, r.stdout, web.calls], [1, '', []]);
  ok(r.stderr.includes('nothing was sent. Reload it'), r.stderr);
});
