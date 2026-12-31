import test, { is, ok } from 'tst';
import { answer, away, network, REASONS } from './redirects.js';
import { run } from './run.js';

const IMS = 'https://ims-na1.adobelogin.com/ims/token/v3';
const SECRET = 'made-up-client-secret';
const ADC = ['--client-id', 'cid', '--client-secret', SECRET];
const SITE = ['--site', 'my.site.com'];
const COMMANDS = [
  ['token', ...ADC],
  ['list', ...SITE, ...ADC],
  ['purge', ...SITE, '--service', 'f', '--all', ...ADC],
];

const cli = (words, web) =>
  run('scripts/aem-edge-functions.jsh', words, {
    fetch: web.fetch,
    modules: {
      'sliccy:browser': {},
      'sliccy:fmt': { table: (rows) => rows.join('\n') },
    },
  });
const minted = (url) => answer(url === IMS ? { access_token: 'minted' } : { items: [] });

test('the request with the client secret asks fetch to fail at a redirect', async () => {
  for (const words of COMMANDS) {
    const web = network(minted);
    const r = await cli([...words, '--json'], web);
    is(r.exitCode, 0, r.stderr);
    is(
      web.calls
        .filter((c) => String(c.body).includes(SECRET))
        .map((c) => [c.method, c.url, c.redirect]),
      [['POST', IMS, 'error']]
    );
  }
});

test('a redirect of the login ends every command with exit 1, and no other host is asked', async () => {
  for (const kind of Object.keys(REASONS)) {
    for (const words of COMMANDS) {
      for (const extra of [[], ['--json']]) {
        const web = network(away, kind);
        const r = await cli([...words, ...extra], web);
        is([r.exitCode, r.stdout], [1, ''], `${kind} ${words[0]}`);
        is(
          web.calls.map((c) => c.url),
          [IMS]
        );
        ok(r.stderr.includes(REASONS[kind]('https://ims-na1.adobelogin.com')), r.stderr);
        ok(r.stderr.includes('no other host got the client secret'), r.stderr);
        ok(!r.stderr.includes(SECRET));
      }
    }
  }
});

test('a SLICC that cannot refuse redirects sends nothing and says to update it', async () => {
  const web = network(minted, 'outdated');
  const r = await cli(['token', ...ADC, '--json'], web);
  is([r.exitCode, r.stdout, web.calls], [1, '', []]);
  ok(r.stderr.includes('nothing was sent. Reload it'), r.stderr);
});
