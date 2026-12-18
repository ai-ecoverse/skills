import test, { is, ok } from 'tst';
import { run } from './run.js';

const noTab = {
  findTab: async () => {
    throw new Error('help must not look for a tab');
  },
};

for (const words of [[], ['--help'], ['checkins', '--help'], ['venue', '-h']]) {
  test(`swarm ${words.join(' ')} prints usage and exits 0 without a tab`, async () => {
    const r = await run('scripts/swarm.jsh', words, { modules: { 'sliccy:browser': noTab } });
    is(r.exitCode, 0);
    ok(r.stdout.startsWith('swarm — Foursquare/Swarm check-in history'));
    ok(r.stdout.includes('swarm search <query> --near=<lat,lng>'));
    is(r.stderr, '');
  });
}
